import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { canOverride, MS, RecurrenceError, validateOccurrence, weeklySlots } from '@saddlio/domain';
import type { Blackout, Occurrence, Reason } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { fitsSlots, slotsSql, slotsText } from '../common/hours.ts';
import type { Slot } from '../common/hours.ts';
import { parse } from '../common/validate.ts';
import { ACCOUNT_STATUS, AUDIT, ENTITY, LEAVE_STATUS, LIMITS, OCCURRENCE_STATUS, PG_ERROR, RIDE_FORMAT, ROLE, SCHEDULE_KIND, LEVELS } from '../config/constants.ts';
import { sessionHorses } from '../common/sql.ts';
import { nameReader, riderNamesSql } from '../common/rider-names.ts';
import { DbService } from '../db/db.service.ts';
import { CreateClass, AvailabilityQuery, CreateSeries, ListQuery, OccurrenceId, PublishOccurrence, UpdateOccurrence } from './schedule.schemas.ts';
import { writeAudit } from '../common/audit.ts';
import { queueForRider } from '../notifications/outbox.ts';
import type { Tx } from '../bookings/core.ts';
import { pgErrorCode } from '../common/errors.ts';

const EPOCH_MS = (col: string) => `(extract(epoch from ${col}) * 1000)::bigint`;
const iso = (ms: number) => new Date(ms).toISOString();

/** The branch a request acts on: the one asked for if the user works there, or their only branch. */
function branchFor(requested: string | undefined, user: AuthUser): string {
  if (requested) {
    if (!user.branchIds.includes(requested)) throw new ForbiddenException('You do not work in that branch.');
    return requested;
  }
  if (user.branchIds.length === 1) return user.branchIds[0];
  if (user.branchIds.length === 0) throw new ForbiddenException('Your account is not linked to a branch.');
  throw new BadRequestException({ message: 'branchId is required.', problems: [{ field: 'branchId', message: 'is required for people who work in more than one branch' }] });
}

/** Everything needed to put a session on the schedule. A class and a ride both end up as one of these. */
export interface OccurrenceSpec {
  branchId?: string;
  title: string;
  arenaId: string;
  coachId: string;
  format: string;
  minLevel: string;
  status: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  priceMinor: number;
  override?: { reason: string };
  singleVisit?: boolean;
}
/** What a ride adds: it is run inside the same transaction, so the ride type it reads cannot change before the ride is saved. */
export interface RideFill {
  rideTypeId: string;
  minAgeYears: number | null;
  /** Column values copied onto the ride. */
  extra?: Record<string, unknown>;
  spec: Pick<OccurrenceSpec, 'title' | 'minLevel' | 'capacity' | 'priceMinor' | 'endsAt'>;
}
export type PrepareRide = (c: Tx, branchId: string, spec: OccurrenceSpec) => Promise<RideFill>;

/**
 * Two people took the same arena or coach at the same moment. The database refuses the second one either as an overlap, or,
 * when both rows went in together and each waited for the other, as a deadlock. Both mean "someone else got there first".
 */
const isClash = (e: unknown): boolean => ([PG_ERROR.EXCLUSION_VIOLATION, PG_ERROR.DEADLOCK_DETECTED] as string[]).includes(pgErrorCode(e) ?? '');

@Injectable()
export class ScheduleService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListQuery, query);
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    if (to <= from) throw new BadRequestException({ message: 'The end must be after the start.', problems: [{ field: 'to', message: 'must be after from' }] });
    if (to - from > LIMITS.scheduleMaxRangeDays * MS.day) throw new BadRequestException({ message: `The date range may be at most ${LIMITS.scheduleMaxRangeDays} days.`, problems: [{ field: 'to', message: 'range too long' }] });
    const branchId = branchFor(q.branchId, user);

    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const r = await c.query(
        `SELECT o.id, o.title, o.format, o.min_level AS "minLevel", o.status, o.capacity,
                o.price_minor AS "priceMinor", o.arena_id AS "arenaId", a.name AS "arenaName",
                -- The places really on offer: no more than the arena takes, or than the horses assigned where a horse is required.
                -- A ride in an open slot has its own riders plus whatever the slot still has free (the other ride types share it).
                CASE WHEN o.slot_id IS NOT NULL THEN LEAST(o.capacity,
                  (SELECT count(*)::int FROM bookings k WHERE k.occurrence_id = o.id
                      AND (k.status IN ('confirmed','checked_in','completed') OR (k.status = 'pending_office_payment' AND k.hold_expires_at > now())))
                  + GREATEST(0, (SELECT s.capacity - (SELECT count(*)::int FROM bookings k JOIN occurrences x ON x.id = k.occurrence_id WHERE x.slot_id = s.id
                      AND (k.status IN ('confirmed','checked_in','completed') OR (k.status = 'pending_office_payment' AND k.hold_expires_at > now()))) FROM slots s WHERE s.id = o.slot_id)))
                ELSE LEAST(o.capacity,
                      CASE WHEN EXISTS (SELECT 1 FROM occurrence_overrides v WHERE v.occurrence_id = o.id AND 'ARENA_CAPACITY' = ANY(v.codes)) THEN o.capacity ELSE a.max_capacity END,
                      CASE WHEN o.horse_required AND EXISTS (SELECT 1 FROM horse_assignments h WHERE h.occurrence_id = o.id)
                           THEN (SELECT count(DISTINCT h.horse_id)::int FROM horse_assignments h JOIN horses x ON x.id = h.horse_id WHERE h.occurrence_id = o.id AND x.status = 'available')
                           ELSE o.capacity END) END AS places,
                o.coach_id AS "coachId", ac.full_name AS "coachName",
                o.ride_type_id AS "rideTypeId", o.min_age_years AS "minAgeYears", o.series_id AS "seriesId", o.slot_id AS "slotId",
                ${sessionHorses('o.id')} AS horses,
                ${riderNamesSql('k.occurrence_id = o.id', '$12', '$13', 'o.coach_id')} AS riders,
                (SELECT count(*)::int FROM bookings k WHERE k.occurrence_id = o.id
                    AND (k.status IN ('confirmed','checked_in','completed') OR (k.status = 'pending_office_payment' AND k.hold_expires_at > now()))) AS booked,
                lower(o.during) AS "startsAt", upper(o.during) AS "endsAt"
           FROM occurrences o
           JOIN arenas a ON a.id = o.arena_id
           JOIN accounts ac ON ac.id = o.coach_id
          WHERE o.branch_id = $1 AND o.during && tstzrange($2::timestamptz, $3::timestamptz)
            AND ($4::boolean = false OR o.status = $5)
            AND ($7::text IS NULL OR (CASE WHEN o.format = $8 THEN $9 ELSE $10 END) = $7)
            AND ($11::uuid IS NULL OR o.coach_id = $11)
          ORDER BY lower(o.during)
          LIMIT $6`,
        [branchId, iso(from), iso(to), user.role === ROLE.CUSTOMER, OCCURRENCE_STATUS.PUBLISHED, LIMITS.scheduleListLimit,
         q.kind ?? null, RIDE_FORMAT, SCHEDULE_KIND.RIDE, SCHEDULE_KIND.CLASS, user.role === ROLE.COACH ? user.id : null, ...nameReader(user)],
      );
      return r.rows;
    });
  }

  async create(body: unknown, user: AuthUser) {
    return this.createOccurrence(parse(CreateClass, body), user);
  }

  /**
   * Which coaches and arenas are free for a time, and why the others are not: another session, approved leave, a closure,
   * or the coach's own working pattern. Saving still runs every check; this only stops the lists offering what will be refused.
   */
  async availability(query: unknown, user: AuthUser) {
    const q = parse(AvailabilityQuery, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const cur = q.excludeId
        ? (await c.query(`SELECT min_level AS "minLevel", format::text AS format, extract(epoch FROM upper(during) - lower(during))::int AS seconds FROM occurrences WHERE id = $1`, [q.excludeId])).rows[0]
        : undefined;
      const startsAt = Date.parse(q.startsAt);
      // Without an end, the session keeps its present length; a new one is taken as an hour.
      const endsAt = q.endsAt ? Date.parse(q.endsAt) : startsAt + (cur?.seconds ?? 3600) * 1000;
      if (endsAt <= startsAt) throw new BadRequestException({ message: 'The end must be after the start.', problems: [{ field: 'endsAt', message: 'must be after startsAt' }] });
      const from = iso(startsAt);
      const to = iso(endsAt);
      const local = (
        await c.query(
          `SELECT to_char($1::timestamptz AT TIME ZONE time_zone, 'HH24:MI') AS "from", to_char($2::timestamptz AT TIME ZONE time_zone, 'HH24:MI') AS "to",
                  to_char($1::timestamptz AT TIME ZONE time_zone, 'YYYY-MM-DD') AS day, extract(dow FROM $1::timestamptz AT TIME ZONE time_zone)::int AS dow, time_zone AS tz
             FROM branches WHERE id = $3`,
          [from, to, branchId],
        )
      ).rows[0] as { from: string; to: string; day: string; dow: number; tz: string };
      const busy = (
        await c.query(
          `SELECT arena_id AS "arenaId", coach_id AS "coachId", title, to_char(lower(during) AT TIME ZONE $5, 'HH24:MI') AS at FROM occurrences
            WHERE branch_id = $1 AND status <> 'cancelled' AND during && tstzrange($2::timestamptz, $3::timestamptz) AND ($4::uuid IS NULL OR id <> $4)`,
          [branchId, from, to, q.excludeId ?? null, local.tz],
        )
      ).rows as { arenaId: string; coachId: string; title: string; at: string }[];

      const staff = (
        await c.query(
          `SELECT a.id, a.full_name AS name,
                  EXISTS (SELECT 1 FROM staff_unavailability u WHERE u.staff_account_id = a.id AND u.status = $5 AND u.during && tstzrange($3::timestamptz, $4::timestamptz)) AS away
             FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE ab.branch_id = $1 AND a.role = $2 AND a.status = $6 ORDER BY a.full_name`,
          [branchId, ROLE.COACH, from, to, LEAVE_STATUS.APPROVED, ACCOUNT_STATUS.ACTIVE],
        )
      ).rows as { id: string; name: string; away: boolean }[];
      const coaches = [];
      for (const s of staff) {
        const reasons = busy.filter((b) => b.coachId === s.id).map((b) => `Has ${b.title} at ${b.at}.`);
        if (s.away) reasons.push('On approved leave.');
        const spec = { coachId: s.id, minLevel: q.minLevel ?? cur?.minLevel ?? LEVELS[0], format: q.format ?? cur?.format ?? 'ride' } as OccurrenceSpec;
        reasons.push(...(await this.instructorReasons(c, spec, local, q.excludeId)).map((r) => r.message));
        coaches.push({ id: s.id, name: s.name, free: reasons.length === 0, reasons });
      }

      const places = (
        await c.query(
          `SELECT a.id, a.name, ARRAY(SELECT ac.coach_id FROM arena_coaches ac WHERE ac.arena_id = a.id) AS "coachIds", a.shared_use AS shared, a.supported_levels::text[] AS levels, ${slotsSql('a.id')} AS hours, EXISTS (SELECT 1 FROM arena_closures x WHERE x.arena_id = a.id AND x.during && tstzrange($2::timestamptz, $3::timestamptz)) AS closed
             FROM arenas a WHERE a.branch_id = $1 AND a.removed_at IS NULL AND a.active AND NOT a.off_site ORDER BY a.name`,
          [branchId, from, to],
        )
      ).rows as { id: string; name: string; shared: boolean; closed: boolean; levels: string[]; hours: Slot[]; coachIds: string[] }[];
      const level = q.minLevel ?? cur?.minLevel;
      const arenas = places.map((a) => {
        // A shared arena takes several sessions at once; its limit is checked by places when saving.
        const reasons = a.shared ? [] : busy.filter((b) => b.arenaId === a.id).map((b) => `Used by ${b.title} at ${b.at}.`);
        if (a.closed) reasons.push('Closed at this time.');
        if (!fitsSlots(a.hours, local.from, local.to)) reasons.push(`Open ${slotsText(a.hours)} only.`);
        if (level && !a.levels.includes(level)) reasons.push(`Not for ${level} riders.`);
        return { id: a.id, name: a.name, free: reasons.length === 0, reasons, coachIds: a.coachIds };
      });
      return { coaches, arenas };
    });
  }

  /** What the instructor's profile says against this session (INS-001, INS-002, BR-010). */
  private async instructorReasons(c: Tx, b: OccurrenceSpec, local: { from: string; to: string; day: string; dow: number; tz: string }, replacing?: string): Promise<Reason[]> {
    const p = (
      await c.query(
        `SELECT levels::text[] AS levels, formats::text[] AS formats, to_char(certification_expires, 'YYYY-MM-DD') AS "certExpires", work_days AS "workDays",
                to_char(work_from, 'HH24:MI') AS "workFrom", to_char(work_to, 'HH24:MI') AS "workTo", max_sessions_per_day AS "perDay"
           FROM staff_profiles WHERE account_id = $1`,
        [b.coachId],
      )
    ).rows[0];
    if (!p) return [];
    const out: Reason[] = [];
    const say = (code: string, message: string) => out.push({ code, message });
    if (!p.levels.includes(b.minLevel)) say('COACH_NOT_QUALIFIED', `The instructor is not qualified for ${b.minLevel} riders.`);
    if (p.formats.length && !p.formats.includes(b.format)) say('COACH_NOT_QUALIFIED_FORMAT', 'The instructor is not qualified for this kind of class or ride.');
    if (p.certExpires && p.certExpires < local.day) say('COACH_CERT_EXPIRED', `The instructor's certificate expires on ${p.certExpires}.`);
    if ((p.workDays.length && !p.workDays.includes(local.dow)) || (p.workFrom && (local.from < p.workFrom || local.to > p.workTo))) say('COACH_NOT_WORKING', 'This is outside the instructor\'s working pattern.');
    if (p.perDay) {
      const n = (
        await c.query(
          `SELECT count(*)::int AS n FROM occurrences WHERE coach_id = $1 AND status <> 'cancelled' AND ($4::uuid IS NULL OR id <> $4) AND to_char(lower(during) AT TIME ZONE $3, 'YYYY-MM-DD') = $2`,
          [b.coachId, local.day, local.tz, replacing ?? null],
        )
      ).rows[0].n as number;
      if (n + 1 > p.perDay) say('COACH_DAILY_LIMIT', `The instructor already has ${n} of ${p.perDay} sessions that day.`);
    }
    return out;
  }

  /**
   * Publishes a draft, or changes a session that has not started. The same clash, closure, leave, arena and opening-hours
   * checks as a new session run again. Moving the time or the arena frees the horses, so they are chosen again for the new slot.
   */
  async change(rawId: string, body: unknown, user: AuthUser, publish = false) {
    const { id } = parse(OccurrenceId, { id: rawId });
    const b: Partial<OccurrenceSpec> & { override?: { reason: string } } = publish ? parse(PublishOccurrence, body ?? {}) : parse(UpdateOccurrence, body);
    const override = b.override ? { reason: b.override.reason, byRole: user.role as 'reception' | 'manager' | 'owner', byUserId: user.id } : undefined;
    const refuse = (message: string, code: string) => new ConflictException({ message, problems: [{ code, message }] });

    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const o = (
          await c.query(
            `SELECT branch_id AS "branchId", title, format, min_level AS "minLevel", arena_id AS "arenaId", coach_id AS "coachId", capacity,
                    price_minor AS "priceMinor", status, ride_type_id AS "rideTypeId", slot_id AS "slotId", ${EPOCH_MS('lower(during)')} AS "startsAt", ${EPOCH_MS('upper(during)')} AS "endsAt"
               FROM occurrences WHERE id = $1 FOR UPDATE`,
            [id],
          )
        ).rows[0];
        if (!o) throw new NotFoundException('Class not found.');
        // A ride in a slot keeps the slot's time, place and coach, so those are changed on the slot.
        if (o.slotId) throw refuse('This ride is in a slot. Change the slot instead.', 'IN_SLOT');
        const was = { startsAt: Number(o.startsAt), endsAt: Number(o.endsAt) };
        if (o.status !== OCCURRENCE_STATUS.DRAFT && o.status !== OCCURRENCE_STATUS.PUBLISHED) throw refuse(`A ${o.status} session cannot be changed.`, 'NOT_EDITABLE');
        if (publish && o.status !== OCCURRENCE_STATUS.DRAFT) throw refuse('This is already published.', 'ALREADY_PUBLISHED');
        if (was.startsAt <= Date.now()) throw refuse('This session has already started.', 'ALREADY_STARTED');
        if (o.rideTypeId && (b.minLevel !== undefined || b.priceMinor !== undefined || b.endsAt !== undefined || b.title !== undefined)) {
          throw refuse('A ride takes its name, level, price and length from the ride type.', 'FIXED_BY_RIDE_TYPE');
        }
        const startsAt = b.startsAt ? Date.parse(b.startsAt) : was.startsAt;
        // Moving only the start keeps the length.
        const endsAt = b.endsAt ? Date.parse(b.endsAt) : startsAt + (was.endsAt - was.startsAt);
        const next: OccurrenceSpec = {
          title: b.title ?? o.title, format: o.format, minLevel: b.minLevel ?? o.minLevel, arenaId: b.arenaId ?? o.arenaId, coachId: b.coachId ?? o.coachId,
          capacity: b.capacity ?? o.capacity, priceMinor: b.priceMinor ?? o.priceMinor, status: publish ? OCCURRENCE_STATUS.PUBLISHED : o.status,
          startsAt: iso(startsAt), endsAt: iso(endsAt),
        };
        const booked = (
          await c.query(
            `SELECT rider_id AS "riderId" FROM bookings WHERE occurrence_id = $1 AND (status IN ('confirmed','checked_in') OR (status = 'pending_office_payment' AND hold_expires_at > now()))`,
            [id],
          )
        ).rows.map((r) => r.riderId as string);
        if (booked.length && (next.priceMinor !== o.priceMinor || next.minLevel !== o.minLevel)) throw refuse('Riders are already booked, so the price and level cannot change.', 'HAS_BOOKINGS');
        if (next.capacity < booked.length) throw refuse(`${booked.length} riders are booked. Places cannot be fewer than that.`, 'BELOW_BOOKED');
        const moved = startsAt !== was.startsAt || endsAt !== was.endsAt;
        if (moved && booked.length) {
          const clash = await c.query(
            `SELECT r.full_name AS name FROM bookings k JOIN occurrences x ON x.id = k.occurrence_id JOIN riders r ON r.id = k.rider_id
              WHERE k.rider_id = ANY($1::uuid[]) AND k.occurrence_id <> $2 AND k.status IN ('pending_office_payment','confirmed','checked_in') AND x.status <> 'cancelled'
                AND x.during && tstzrange($3::timestamptz, $4::timestamptz)`,
            [booked, id, next.startsAt, next.endsAt],
          );
          if (clash.rowCount) throw refuse(`These riders have another booking then: ${clash.rows.map((r) => r.name).join(', ')}.`, 'RIDER_OVERLAP');
        }
        // Free the horses first: their time slot belongs to the old plan.
        if (publish && (await c.query(`SELECT 1 FROM occurrences o WHERE o.id = $1 AND o.horse_required AND NOT EXISTS (SELECT 1 FROM horse_assignments h WHERE h.occurrence_id = o.id)`, [id])).rowCount) {
          throw refuse('Assign this ride’s horses before publishing it.', 'HORSE_REQUIRED');
        }
        const relocated = moved || next.arenaId !== o.arenaId;
        const horsesFreed = relocated ? ((await c.query(`DELETE FROM horse_assignments WHERE occurrence_id = $1`, [id])).rowCount ?? 0) : 0;
        const r = await this.place(c, o.branchId, next, user, override, undefined, { replacing: id });

        const old: Record<string, unknown> = { ...o, startsAt: iso(was.startsAt), endsAt: iso(was.endsAt) };
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const k of ['title', 'minLevel', 'arenaId', 'coachId', 'capacity', 'priceMinor', 'status', 'startsAt', 'endsAt'] as const) {
          if (old[k] !== next[k]) changes[k] = { from: old[k], to: next[k] };
        }
        await writeAudit(c, user, o.branchId, publish ? 'occurrence.publish' : 'occurrence.update', ENTITY.OCCURRENCE, id, { changes, overridden: r.overridden, reason: override?.reason ?? null });
        // Riders are told when the time or the arena changes, not when only the coach does: they do not choose a coach when they book.
        const material = relocated;
        if (material) {
          for (const riderId of booked) await queueForRider(c, riderId, { event: 'class.changed', branchId: o.branchId, occurrenceId: id, dedupeKey: `occurrence:${id}:changed:${Date.now()}:${riderId}`, data: {} });
        }
        return { id, status: next.status, changed: Object.keys(changes), horsesFreed, ridersTold: material ? booked.length : 0 };
      });
    } catch (e: unknown) {
      if (isClash(e)) throw new ConflictException('Someone else just booked that arena or coach at this time. Please check the schedule and try again.');
      throw e;
    }
  }

  /**
   * A class that repeats every 1 to 4 weeks, at the same clock time in the branch's time zone. Every date goes through the
   * same checks as a single class (clashes, closures, leave, override rules), all inside ONE transaction:
   *  - by default, if any date cannot be scheduled nothing is saved and the answer lists the dates that failed;
   *  - with skipConflicts, the dates that work are saved and the others are reported;
   *  - with dryRun, nothing is saved and the answer says what would happen.
   */
  async createSeries(body: unknown, user: AuthUser) {
    const b = parse(CreateSeries, body);
    const branchId = branchFor(b.branchId, user);
    const override = b.override ? { reason: b.override.reason, byRole: user.role as 'reception' | 'manager' | 'owner', byUserId: user.id } : undefined;

    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const tz = (await c.query(`SELECT time_zone FROM branches WHERE id = $1`, [branchId])).rows[0]?.time_zone as string | undefined;
      if (!tz) throw new BadRequestException('Unknown branch.');
      // A one-off visit is one dated session, by definition (BKG-013).
      if (b.singleVisit) {
        const message = 'A one-off Trial or Single Class cannot repeat.';
        throw new UnprocessableEntityException({ message, problems: [{ code: 'SINGLE_VISIT_NO_SERIES', message }] });
      }

      let slots;
      try {
        slots = weeklySlots({ startsAt: Date.parse(b.startsAt), endsAt: Date.parse(b.endsAt) }, { everyWeeks: b.repeat.everyWeeks, count: b.repeat.count, untilDate: b.repeat.until }, tz);
      } catch (e: unknown) {
        if (e instanceof RecurrenceError) throw new BadRequestException({ message: e.message, problems: [{ field: 'repeat', message: e.message }] });
        throw e;
      }

      let seriesId: string | undefined;
      if (!b.dryRun) {
        seriesId = (
          await c.query(
            `INSERT INTO schedule_series (branch_id, title, every_weeks, first_starts_at, session_count, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [branchId, b.title, b.repeat.everyWeeks, iso(slots[0].startsAt), slots.length, user.id],
          )
        ).rows[0].id as string;
      }

      const created: { id: string | null; startsAt: string; endsAt: string; overridden: boolean }[] = [];
      const skipped: { startsAt: string; endsAt: string; problems: unknown[] }[] = [];
      const { repeat: _repeat, skipConflicts: _skip, dryRun: _dry, ...single } = b;
      for (const slot of slots) {
        const spec: OccurrenceSpec = { ...single, startsAt: iso(slot.startsAt), endsAt: iso(slot.endsAt) };
        // A savepoint per date: a date the database itself refuses (two people scheduling at the same moment) must not spoil the others.
        await c.query('SAVEPOINT series_slot');
        try {
          const r = await this.place(c, branchId, spec, user, override, undefined, { seriesId, dryRun: b.dryRun });
          await c.query('RELEASE SAVEPOINT series_slot');
          created.push({ id: r.id, startsAt: spec.startsAt, endsAt: spec.endsAt, overridden: r.overridden });
        } catch (e: unknown) {
          await c.query('ROLLBACK TO SAVEPOINT series_slot');
          let problems: unknown[];
          if (e instanceof UnprocessableEntityException) problems = ((e.getResponse() as { problems?: unknown[] }).problems ?? []);
          else if (isClash(e)) problems = [{ code: 'CLASH', message: 'Someone else just booked that arena or coach at this time.' }];
          else throw e;
          skipped.push({ startsAt: spec.startsAt, endsAt: spec.endsAt, problems });
        }
      }

      if (!b.dryRun && skipped.length > 0 && !b.skipConflicts) {
        throw new UnprocessableEntityException({
          message: `${skipped.length} of ${slots.length} dates cannot be scheduled, so nothing was saved. Fix them, or choose to skip the dates that clash.`,
          problems: skipped.map((s) => ({ date: s.startsAt, reasons: s.problems })),
        });
      }
      if (!b.dryRun && created.length === 0) throw new UnprocessableEntityException({ message: 'None of the dates can be scheduled.', problems: skipped.map((s) => ({ date: s.startsAt, reasons: s.problems })) });

      if (!b.dryRun) {
        await c.query(`UPDATE schedule_series SET session_count = $2 WHERE id = $1`, [seriesId, created.length]);
        await writeAudit(c, user, branchId, AUDIT.SERIES_CREATE, ENTITY.OCCURRENCE, seriesId as string, { title: b.title, everyWeeks: b.repeat.everyWeeks, created: created.length, skipped: skipped.length });
      }
      return { seriesId: seriesId ?? null, dryRun: b.dryRun, created, skipped };
    });
  }

  /**
   * The one place a class or a ride is put on the schedule, so both get the same clash, closure, leave and override checks.
   * For a ride, `prepareRide` fills in the price, length, level and minimum age from the ride type, inside the transaction.
   */
  async createOccurrence(input: OccurrenceSpec, user: AuthUser, prepareRide?: PrepareRide) {
    const branchId = branchFor(input.branchId, user);
    const override = input.override
      ? { reason: input.override.reason, byRole: user.role as 'reception' | 'manager' | 'owner', byUserId: user.id }
      : undefined;

    try {
      return await this.db.scoped({ branchIds: [branchId], role: user.role }, (c) => this.place(c, branchId, input, user, override, prepareRide));
    } catch (e: unknown) {
      // The database is the last line of defence if two people schedule at the same moment.
      if (isClash(e)) throw new ConflictException('Someone else just booked that arena or coach at this time. Please check the schedule and try again.');
      if (pgErrorCode(e) === PG_ERROR.FOREIGN_KEY_VIOLATION) throw new BadRequestException('Unknown branch, arena or coach.');
      if (pgErrorCode(e) === PG_ERROR.INSUFFICIENT_PRIVILEGE) throw new ForbiddenException('That is outside the branches you may work in.');
      throw e;
    }
  }

  /**
   * Validates one session and, unless it is only a check, saves it. Runs inside the caller's transaction, so a whole series
   * can be placed in one go. Throws UnprocessableEntityException (with the reasons) when the session cannot be scheduled.
   */
  async place(
    c: Tx, branchId: string, input: OccurrenceSpec, user: AuthUser,
    override: { reason: string; byRole: 'reception' | 'manager' | 'owner'; byUserId: string } | undefined,
    prepareRide?: PrepareRide, extra: { seriesId?: string; dryRun?: boolean; replacing?: string } = {},
  ): Promise<{ id: string | null; overridden: boolean; problems: Reason[] }> {
    let b: OccurrenceSpec = input;
    let rideTypeId: string | null = null;
    let minAgeYears: number | null = null;
    let copied: Record<string, unknown> = {};
    if (prepareRide) {
      const fill = await prepareRide(c, branchId, input);
      b = { ...input, ...fill.spec };
      rideTypeId = fill.rideTypeId;
      minAgeYears = fill.minAgeYears;
      copied = fill.extra ?? {};
    }
    const startsAt = Date.parse(b.startsAt);
    const endsAt = Date.parse(b.endsAt);
    const from = iso(Math.min(startsAt, endsAt));
    const to = iso(Math.max(startsAt, endsAt));

    // The arena and the coach must belong to this branch (row-level security hides other branches' arenas).
    const arena = (
      await c.query(`SELECT max_capacity AS "maxCapacity", supported_levels::text[] AS levels, shared_use AS shared, ${slotsSql('arenas.id')} AS hours,
              ARRAY(SELECT ac.coach_id FROM arena_coaches ac WHERE ac.arena_id = arenas.id) AS "coachIds",
              (SELECT string_agg(s.full_name, ', ' ORDER BY s.full_name) FROM arena_coaches ac JOIN accounts s ON s.id = ac.coach_id WHERE ac.arena_id = arenas.id) AS "coachNames" FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL AND active`, [b.arenaId, branchId])
    ).rows[0];
    if (!arena) throw new BadRequestException('Unknown arena for this branch.');
    const coach = await c.query(
      `SELECT 1 FROM accounts a JOIN account_branches ab ON ab.account_id = a.id
        WHERE a.id = $1 AND ab.branch_id = $2 AND a.role = $3 AND a.status = $4`,
      [b.coachId, branchId, ROLE.COACH, ACCOUNT_STATUS.ACTIVE],
    );
    if (coach.rowCount === 0) throw new BadRequestException('Unknown coach for this branch.');

    const existingRows = await c.query(
      `SELECT id, ${EPOCH_MS('lower(during)')} AS "startsAt", ${EPOCH_MS('upper(during)')} AS "endsAt",
              capacity, arena_id AS "arenaId", coach_id AS "coachId", min_level AS "minLevel",
              status, format, price_minor AS "priceMinor"
         FROM occurrences
        WHERE branch_id = $1 AND status <> $4
          AND during && tstzrange($2::timestamptz, $3::timestamptz)`,
      [branchId, from, to, OCCURRENCE_STATUS.CANCELLED],
    );
    const existing: Occurrence[] = existingRows.rows.map((o) => ({ ...(o as Omit<Occurrence, 'startsAt' | 'endsAt'>), startsAt: Number(o.startsAt), endsAt: Number(o.endsAt) }));

    const closures = await c.query(
      `SELECT id, arena_id AS "targetId", ${EPOCH_MS('lower(during)')} AS "from", ${EPOCH_MS('upper(during)')} AS "to"
         FROM arena_closures WHERE arena_id = $1 AND during && tstzrange($2::timestamptz, $3::timestamptz)`,
      [b.arenaId, from, to],
    );
    const leave = await c.query(
      `SELECT id, staff_account_id AS "targetId", ${EPOCH_MS('lower(during)')} AS "from", ${EPOCH_MS('upper(during)')} AS "to"
         FROM staff_unavailability
        WHERE staff_account_id = $1 AND status = $4 AND during && tstzrange($2::timestamptz, $3::timestamptz)`,
      [b.coachId, from, to, LEAVE_STATUS.APPROVED],
    );
    const blackouts: Blackout[] = [
      ...closures.rows.map((r) => ({ id: r.id, kind: 'arena_closure' as const, targetId: r.targetId, from: Number(r.from), to: Number(r.to) })),
      ...leave.rows.map((r) => ({ id: r.id, kind: 'coach_unavailable' as const, targetId: r.targetId, from: Number(r.from), to: Number(r.to) })),
    ];

    // Opening hours and holidays are read on the branch's own clock.
    const open = (
      await c.query(
        `SELECT (opens_at IS NOT NULL AND (($1::timestamptz AT TIME ZONE time_zone)::time < opens_at
                  OR ($2::timestamptz AT TIME ZONE time_zone)::time > closes_at
                  OR ($2::timestamptz AT TIME ZONE time_zone)::date <> ($1::timestamptz AT TIME ZONE time_zone)::date)) AS outside,
                (($1::timestamptz AT TIME ZONE time_zone)::date = ANY(holidays)) AS holiday
           FROM branches WHERE id = $3`,
        [from, to, branchId],
      )
    ).rows[0];

    // The session's day and clock times as the branch sees them.
    const local = (
      await c.query(
        `SELECT to_char($1::timestamptz AT TIME ZONE time_zone, 'HH24:MI') AS "from", to_char($2::timestamptz AT TIME ZONE time_zone, 'HH24:MI') AS "to",
                to_char($1::timestamptz AT TIME ZONE time_zone, 'YYYY-MM-DD') AS day, extract(dow FROM $1::timestamptz AT TIME ZONE time_zone)::int AS dow, time_zone AS tz
           FROM branches WHERE id = $3`,
        [from, to, branchId],
      )
    ).rows[0];
    if (b.singleVisit && !extra.replacing) copied = { single_visit: true };
    // A new session takes the youngest age and heaviest rider set for its level (Administration, Horse levels).
    if (!extra.replacing) {
      const limit = (await c.query(`SELECT min_rider_age AS age, max_rider_weight_kg AS weight FROM horse_levels WHERE branch_id = $1 AND level = $2`, [branchId, b.minLevel])).rows[0] as { age: number | null; weight: number | null } | undefined;
      minAgeYears ??= limit?.age ?? null;
      if (limit?.weight && !copied.max_rider_weight_kg) copied = { ...copied, max_rider_weight_kg: limit.weight };
    }
    const formatReasons: Reason[] = [];
    if (arena.coachIds.length && !arena.coachIds.includes(b.coachId)) formatReasons.push({ code: 'ARENA_COACH', message: arena.coachIds.length === 1 ? `${arena.coachNames} is the coach for this arena.` : `The coaches for this arena are ${arena.coachNames}.` });
    if (b.format === 'private' && b.capacity > 1) formatReasons.push({ code: 'FORMAT_CAPACITY', message: 'A private class takes one rider.' });
    if (b.format === 'semi_private' && b.capacity > 3) formatReasons.push({ code: 'FORMAT_CAPACITY', message: 'A semi-private class takes at most three riders.' });
    const extraReasons = await this.instructorReasons(c, b, local as { from: string; to: string; day: string; dow: number; tz: string }, extra.replacing);

    const reasons = validateOccurrence(
      { id: extra.replacing ?? 'new', startsAt, endsAt, capacity: b.capacity, arenaId: b.arenaId, coachId: b.coachId }, existing, blackouts,
      { arenaCapacity: arena.maxCapacity, arenaLevels: arena.levels, minLevel: b.minLevel, outsideOpeningHours: open?.outside === true, onHoliday: open?.holiday === true, now: Date.now(),
        arenaShared: arena.shared === true, outsideArenaHours: !fitsSlots(arena.hours as Slot[], local.from, local.to), extra: [...formatReasons, ...extraReasons] },
    );
    const decision = canOverride(reasons, override);
    if (!decision.ok) {
      throw new UnprocessableEntityException({ message: decision.message ?? 'This class cannot be scheduled.', problems: reasons });
    }
    const overridden = reasons.length > 0;
    if (extra.dryRun) return { id: null as string | null, overridden, problems: reasons }; // a check only: nothing is saved

    if (extra.replacing) {
      // Changing or publishing a session that exists: the same checks, then the row is updated and its override record replaced.
      await c.query(
        `UPDATE occurrences SET title = $2, min_level = $3, arena_id = $4, coach_id = $5, during = tstzrange($6::timestamptz,$7::timestamptz), capacity = $8, price_minor = $9, status = $10, allow_overlap = $11, shared_arena = $12 WHERE id = $1`,
        [extra.replacing, b.title, b.minLevel, b.arenaId, b.coachId, iso(startsAt), iso(endsAt), b.capacity, b.priceMinor, b.status, overridden, arena.shared === true],
      );
      await c.query(`DELETE FROM occurrence_overrides WHERE occurrence_id = $1`, [extra.replacing]);
      if (overridden && override) {
        await c.query(`INSERT INTO occurrence_overrides (occurrence_id, codes, reason, approved_by) VALUES ($1,$2,$3,$4)`, [extra.replacing, reasons.map((r) => r.code), override.reason, override.byUserId]);
      }
      return { id: extra.replacing, overridden, problems: reasons };
    }

    // A shared arena is checked by places, not by time, so the database must not refuse the second session.
    const ins = await c.query(
      `INSERT INTO occurrences (branch_id, title, format, min_level, arena_id, coach_id, during, capacity, price_minor, status, allow_overlap, ride_type_id, min_age_years, series_id)
       VALUES ($1,$2,$3,$4,$5,$6,tstzrange($7::timestamptz,$8::timestamptz),$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [branchId, b.title, b.format, b.minLevel, b.arenaId, b.coachId, iso(startsAt), iso(endsAt), b.capacity, b.priceMinor, b.status, overridden || arena.shared === true, rideTypeId, minAgeYears, extra.seriesId ?? null],
    );
    const id: string = ins.rows[0].id;
    if (arena.shared === true) await c.query(`UPDATE occurrences SET shared_arena = true, allow_overlap = $2 WHERE id = $1`, [id, overridden]);
    const cols = Object.keys(copied); // names come from this file and the ride service, never from the caller
    if (cols.length) await c.query(`UPDATE occurrences SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => copied[k])]);
    if (overridden && override) {
      await c.query(`INSERT INTO occurrence_overrides (occurrence_id, codes, reason, approved_by) VALUES ($1,$2,$3,$4)`, [
        id, reasons.map((r) => r.code), override.reason, override.byUserId,
      ]);
    }
    await writeAudit(c, user, branchId, overridden ? AUDIT.OCCURRENCE_CREATE_OVERRIDE : AUDIT.OCCURRENCE_CREATE, ENTITY.OCCURRENCE, id, { title: b.title, format: b.format, rideTypeId, overridden, problems: reasons.map((r) => r.code) });
    return { id, overridden, problems: reasons };
  }

}
