import { OWNS_RIDER } from '../common/audit.ts';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS } from '@saddlio/domain';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import { AttendanceService } from '../bookings/attendance.service.ts';
import { BookingsService } from '../bookings/bookings.service.ts';
import { ChangesService } from '../bookings/changes.service.ts';
import type { Tx } from '../bookings/core.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { pgErrorCode } from '../common/errors.ts';
import { nameReader, riderNamesSql } from '../common/rider-names.ts';
import { slotsSql } from '../common/hours.ts';
import type { Slot as Hours } from '../common/hours.ts';
import { isoTime } from '../common/schemas.ts';
import { parse } from '../common/validate.ts';
import { CANCEL_CAUSE, CLASS_CANCEL_CAUSES, LIMITS, OCCURRENCE_STATUS, PG_ERROR, PROBLEM, RIDE_FORMAT, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { AssignmentsService } from '../horses/assignments.service.ts';
import { fill, horizon, missing, outside } from './auto-slots.ts';
import { loadPolicy } from '../common/policy.ts';
import { fillFirst, freeTimes, oneEachTime, whyNoArena } from './availability.ts';
import { calendarOf, placesFilled } from './calendar.ts';
import { queueForRider } from '../notifications/outbox.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { RidesService } from './rides.service.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must look like 2026-12-31');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as 08:00');
const places = z.number().int().min(1).max(100);

const Open = z.object({
  branchId: uuid.optional(),
  /** An arena, or none for an outdoor place, which is then named in `location`. */
  arenaId: uuid.optional(),
  location: z.string().trim().min(1).max(60).optional(),
  from: day,
  to: day,
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'choose at least one day').max(7).optional(),
  /** How long each slot lasts. */
  minutes: z.number().int().min(15).max(600).default(60),
  /** Outdoor places have no opening hours of their own, so they are given here. */
  startTime: clock.optional(),
  endTime: clock.optional(),
  capacity: places.optional(),
  /** Used when the arena has no coaches of its own; they take turns. */
  coachIds: z.array(uuid).max(LIMITS.arenaCoachesMax).optional(),
});
const List = z.object({ branchId: uuid.optional(), from: isoTime, to: isoTime });
/** A slot's own id, or the key of a free time nobody has booked yet (place, start, minutes). */
const slotKey = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(_\d{12,14}_\d{2,3}(_any)?)?$/i, 'must be a slot');
const Plan = z.object({ branchId: uuid.optional(), from: day, to: day });
const Free = z.object({ branchId: uuid.optional(), rideTypeId: uuid, riderId: uuid.optional(), from: day, to: day });
const Book = z.object({ riderId: uuid, rideTypeId: uuid, payWith: z.enum(['package', 'office']), packageId: uuid.optional(), payAtSession: z.boolean().optional() })
  .refine((v) => v.payWith !== 'package' || !!v.packageId, { message: 'choose the package', path: ['packageId'] });
const BookMany = z.object({ slotIds: z.array(slotKey).min(1).max(60).refine((a) => new Set(a).size === a.length, 'must not repeat a slot'), riderId: uuid, rideTypeId: uuid, payWith: z.enum(['package', 'office']), packageId: uuid.optional(), payAtSession: z.boolean().optional(),
  /** When the package has too few rides left for a slot, that slot is booked to be paid for instead of being refused. */
  elsePayAtOffice: z.boolean().optional(),
  /** Sent by Weekly plan: these bookings are shown as weekly, even when there is only one. */
  weekly: z.boolean().optional() });
const Id = z.object({ id: uuid });
const Key = z.object({ id: slotKey });
const Change = z.object({ startsAt: isoTime.optional(), arenaId: uuid.optional(), coachId: uuid.optional(), capacity: places.optional() });
const Cancel = z.object({ cause: z.enum(CLASS_CANCEL_CAUSES).default(CANCEL_CAUSE.CLUB), reason: z.string().trim().min(1, 'a reason is required').max(LIMITS.reasonMax) });
const MoveIn = z.object({ bookingId: uuid });
const timings = z.array(z.object({ from: clock, to: clock })).max(6)
  .refine((a) => a.every((x) => x.from < x.to), 'each part of the day must end after it starts')
  .refine((a) => [...a].sort((x, y) => x.from.localeCompare(y.from)).every((x, i, s) => i === 0 || s[i - 1]!.to <= x.from), 'the parts of the day must not overlap');
const monthsAhead = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(6), z.literal(12)]);
const OutdoorSchedule = z.object({
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'choose at least one day').max(7),
  hours: timings,
  coachIds: z.array(uuid).max(LIMITS.arenaCoachesMax),
});
const Schedule = z.object({
  /** How far ahead slots are kept; 0 turns the automatic making off. */
  monthsAhead,
  minutes: z.number().int().min(15).max(600),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'choose at least one day').max(7),
  hours: timings,
  /** The day these timings take effect. */
  from: day,
  /** Only say what would happen. */
  dryRun: z.boolean().default(false),
});
const UNDO = Symbol('dry run');
/** True when a booking was refused for one reason only: the package does not hold enough rides. */
function onlyShortOfRides(e: unknown): boolean {
  if (!(e instanceof HttpException)) return false;
  const problems = (e.getResponse() as { problems?: { code: string }[] }).problems;
  return !!problems?.length && problems.every((p) => p.code === PROBLEM.NO_PACKAGE_BALANCE);
}
interface ScheduleResult { created: number; removed: number; unavailable: number; until: string | null; affected: { slotId: string; startsAt: Date; riders: string[] }[] }

const refuse = (message: string, field: string) => new BadRequestException({ message, problems: [{ field, message }] });
const cannot = (code: string, message: string) => new UnprocessableEntityException({ message, problems: [{ code, message }] });
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const asClock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Bookings that hold a place, as SQL over the bookings row `b`. */
const HOLDS = `(b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))`;
const TAKEN = `(SELECT count(*)::int FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE o.slot_id = s.id AND ${HOLDS})`;
/** Which ride types can be booked into slot `s` in arena `a`, as SQL over the ride_types row `t`. */
const FITS = `t.branch_id = s.branch_id AND t.active
  AND t.duration_minutes <= extract(epoch FROM upper(s.during) - lower(s.during)) / 60
  AND t.in_arena = NOT a.off_site
  AND (NOT t.in_arena OR NOT EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id) OR EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id AND x.arena_id = a.id))
  AND (NOT t.in_arena OR t.any_arena OR t.min_level = ANY (a.supported_levels))
  AND (t.in_arena OR t.location IS NULL OR lower(btrim(t.location)) = lower(a.name))`;
/** Why the slot's time is no longer usable: the arena closed or the coach away. */
const BLOCKED = `CASE
  WHEN NOT a.active OR a.removed_at IS NOT NULL THEN 'This arena is not in use.'
  WHEN EXISTS (SELECT 1 FROM arena_closures k WHERE k.arena_id = s.arena_id AND k.during && s.during) THEN 'The arena is closed at this time.'
  WHEN EXISTS (SELECT 1 FROM staff_unavailability u WHERE u.staff_account_id = s.coach_id AND u.status = 'approved' AND u.during && s.during) THEN 'The coach is away at this time.'
END`;

/** A slot kept (it has riders) although its arena's timings no longer include it. */
const OUTSIDE = `(NOT s.extra AND a.auto_months IS NOT NULL AND EXISTS (SELECT 1 FROM branches br WHERE br.id = s.branch_id AND (lower(s.during) AT TIME ZONE br.time_zone)::date >= coalesce(a.hours_from, '-infinity')
  AND (NOT extract(dow FROM lower(s.during) AT TIME ZONE br.time_zone)::int = ANY (a.slot_weekdays)
    OR NOT EXISTS (SELECT 1 FROM arena_hours h WHERE h.arena_id = a.id AND (lower(s.during) AT TIME ZONE br.time_zone)::time >= h.opens_at AND (upper(s.during) AT TIME ZONE br.time_zone)::time <= h.closes_at))))`;

@Injectable()
export class SlotsService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(RidesService) private readonly rides: RidesService,
    @Inject(BookingsService) private readonly bookings: BookingsService,
    @Inject(ChangesService) private readonly changes: ChangesService,
    @Inject(AttendanceService) private readonly attendance: AttendanceService,
    @Inject(AssignmentsService) private readonly horses: AssignmentsService,
  ) {}

  /** Opens slots for a range of dates: in an arena, one after the other inside its opening hours; outdoors, between the two times given. */
  async open(body: unknown, user: AuthUser) {
    const b = parse(Open, body);
    const branchId = branchFor(b.branchId, user);
    if (!b.arenaId === !b.location) throw refuse('Choose an arena, or name an outdoor location.', 'arenaId');
    const days: string[] = [];
    for (let t = Date.parse(`${b.from}T00:00:00Z`); t <= Date.parse(`${b.to}T00:00:00Z`) && days.length <= LIMITS.generateMaxDays; t += MS.day) days.push(new Date(t).toISOString().slice(0, 10));
    if (!days.length) throw refuse('The last date must not be before the first.', 'to');
    if (days.length > LIMITS.generateMaxDays) throw refuse(`Choose at most ${LIMITS.generateMaxDays} days at a time.`, 'to');
    const chosen = days.filter((d) => !b.weekdays || b.weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay()));

    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const arena = b.arenaId ? await this.arena(c, b.arenaId, branchId) : await this.outdoor(c, branchId, b.location!, b.capacity);
      const hours: Hours[] = b.startTime && b.endTime ? [{ from: b.startTime, to: b.endTime }] : arena.hours;
      if (!hours.length) throw refuse(b.arenaId ? `Set the opening hours of ${arena.name} first, or give a start and end time.` : 'Give a start and end time.', 'startTime');
      const pool = arena.coachIds.length ? arena.coachIds : (b.coachIds ?? []);
      if (!pool.length) throw refuse('Choose a coach.', 'coachIds');
      if (!arena.coachIds.length) {
        const known = await c.query(`SELECT count(*)::int AS n FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE ab.branch_id = $1 AND a.role = $2 AND a.status = 'active' AND a.id = ANY($3::uuid[])`, [branchId, ROLE.COACH, pool]);
        if (known.rows[0].n !== new Set(pool).size) throw refuse('Choose coaches of this branch.', 'coachIds');
      }

      // A slot must end by closing time (11:00 closing means the last one hour slot starts at 10:00).
      const plan: { day: string; at: string }[] = [];
      for (const d of chosen) for (const h of hours) for (let m = minutesOf(h.from); m + b.minutes <= minutesOf(h.to); m += b.minutes) plan.push({ day: d, at: asClock(m) });
      if (!plan.length) throw refuse('No slot fits inside those hours.', 'minutes');
      if (plan.length > LIMITS.generateMaxSessions) throw refuse(`That is more than ${LIMITS.generateMaxSessions} slots. Choose fewer days.`, 'to');
      const starts = (
        await c.query(
          `SELECT (p.day::date + p.at::time) AT TIME ZONE br.time_zone AS s FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS p(day, at, n), branches br WHERE br.id = $3 ORDER BY p.n`,
          [plan.map((p) => p.day), plan.map((p) => p.at), branchId],
        )
      ).rows.map((r) => (r.s as Date).getTime());

      const capacity = Math.min(b.capacity ?? arena.maxCapacity, arena.maxCapacity);
      const skipped: { startsAt: string; reason: string }[] = [];
      let created = 0;
      for (const [i, start] of starts.entries()) {
        const startsAt = new Date(start).toISOString();
        if (start <= Date.now()) { skipped.push({ startsAt, reason: 'This time has passed.' }); continue; }
        const endsAt = new Date(start + b.minutes * MS.minute).toISOString();
        let reason = 'The coach or the arena is already taken at this time.';
        let done = false;
        // The coaches take turns; one who is busy or away is passed over for the next.
        for (let k = 0; k < pool.length && !done; k++) {
          const coachId = pool[(i + k) % pool.length]!;
          await c.query('SAVEPOINT one_slot');
          try {
            const id: string = (await c.query(`INSERT INTO slots (branch_id, arena_id, coach_id, during, capacity, extra) VALUES ($1,$2,$3,tstzrange($4::timestamptz,$5::timestamptz),$6,true) RETURNING id`, [branchId, arena.id, coachId, startsAt, endsAt, capacity])).rows[0].id;
            const why = (await c.query(
              `SELECT coalesce(${BLOCKED}, CASE WHEN EXISTS (SELECT 1 FROM occurrences o WHERE o.slot_id IS NULL AND o.status <> 'cancelled' AND o.during && s.during AND (o.arena_id = s.arena_id OR o.coach_id = s.coach_id))
                                                 THEN 'A ride is already scheduled at this time.'
                               WHEN EXISTS (SELECT 1 FROM slots z WHERE z.arena_id = s.arena_id AND z.id <> s.id AND z.open AND z.during && s.during)
                                                 THEN 'The coach or the arena is already taken at this time.' END) AS why FROM slots s JOIN arenas a ON a.id = s.arena_id WHERE s.id = $1`, [id])).rows[0].why as string | null;
            if (why) { reason = why; await c.query('ROLLBACK TO SAVEPOINT one_slot'); }
            else { done = true; created += 1; }
          } catch (e: unknown) {
            if (pgErrorCode(e) !== PG_ERROR.EXCLUSION_VIOLATION) throw e;
            await c.query('ROLLBACK TO SAVEPOINT one_slot');
          }
          await c.query('RELEASE SAVEPOINT one_slot');
        }
        if (!done) skipped.push({ startsAt, reason });
      }
      await writeAudit(c, user, branchId, 'slots.open', 'arena', arena.id, { created, skipped: skipped.length, from: b.from, to: b.to });
      return { created, skipped };
    });
  }

  private async arena(c: Tx, id: string, branchId: string) {
    const a = (
      await c.query(
        `SELECT id, name, max_capacity AS "maxCapacity", active, ARRAY(SELECT x.coach_id FROM arena_coaches x WHERE x.arena_id = arenas.id ORDER BY x.coach_id) AS "coachIds", ${slotsSql('arenas.id')} AS hours
           FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL AND NOT off_site`,
        [id, branchId],
      )
    ).rows[0] as { id: string; name: string; maxCapacity: number; active: boolean; coachIds: string[]; hours: Hours[] } | undefined;
    if (!a) throw new NotFoundException('Arena not found.');
    if (!a.active) throw cannot('ARENA_INACTIVE', `${a.name} is not active.`);
    return a;
  }

  /** The place an outdoor slot is at, made the first time it is used. Its size is the largest group ever asked for there. */
  private async outdoor(c: Tx, branchId: string, name: string, capacity: number | undefined) {
    const found = (await c.query(`SELECT id, name, max_capacity AS "maxCapacity", off_site AS "offSite" FROM arenas WHERE branch_id = $1 AND lower(name) = lower($2) AND removed_at IS NULL`, [branchId, name])).rows[0] as { id: string; name: string; maxCapacity: number; offSite: boolean } | undefined;
    if (found && !found.offSite) throw refuse(`${found.name} is an arena. Choose it as the arena, or use another name.`, 'location');
    const size = capacity ?? found?.maxCapacity ?? LIMITS.arenaCapacityMax;
    if (found && size > found.maxCapacity) await c.query(`UPDATE arenas SET max_capacity = $2 WHERE id = $1`, [found.id, size]);
    const id = found?.id ?? ((await c.query(`INSERT INTO arenas (branch_id, name, max_capacity, off_site, shared_use) VALUES ($1,$2,$3,true,true) RETURNING id`, [branchId, name, size])).rows[0].id as string);
    return { id, name: found?.name ?? name, maxCapacity: Math.max(size, found?.maxCapacity ?? 0), coachIds: [] as string[], hours: [] as Hours[] };
  }

  /** Open slots in a period, each with the places left and the rides that can be booked into it. */
  async list(query: unknown, user: AuthUser) {
    const q = parse(List, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => ({
      slots: (
        await c.query(
          `SELECT s.id, lower(s.during) AS "startsAt", upper(s.during) AS "endsAt", s.arena_id AS "arenaId", a.name AS "arenaName", a.off_site AS "outdoor",
                  s.coach_id AS "coachId", co.full_name AS "coachName", s.capacity, ${TAKEN} AS booked, ${BLOCKED} AS blocked,
                  ${OUTSIDE} AS "outsideTimings",
                  ${riderNamesSql('x.slot_id = s.id', '$4', '$5', 's.coach_id')} AS riders,
                  coalesce((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'priceMinor', round(t.price_minor * (100 - t.discount_percent) / 100.0)::int,
                              'durationMinutes', t.duration_minutes, 'packageAdjust', t.package_adjust) ORDER BY lower(t.name)) FROM ride_types t WHERE ${FITS}), '[]') AS "rideTypes"
             FROM slots s JOIN arenas a ON a.id = s.arena_id JOIN accounts co ON co.id = s.coach_id
            WHERE s.branch_id = $1 AND s.open AND s.during && tstzrange($2::timestamptz, $3::timestamptz)
            ORDER BY lower(s.during), a.name LIMIT 1000`,
          [branchId, q.from, q.to, ...nameReader(user)],
        )
      ).rows,
    }));
  }

  /** The dashboard calendar's places and unbooked times. A coach is picked only when somebody books, so a coach is given no free times. */
  async calendar(query: unknown, user: AuthUser) {
    const { branchId, from, to } = this.month(query, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, (c) => calendarOf(c, branchId, from, to, user.role !== ROLE.COACH));
  }

  /** The dashboard's "Places filled": riders booked out of every place on offer in those days. */
  async filled(query: unknown, user: AuthUser) {
    const { branchId, from, to } = this.month(query, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, (c) => placesFilled(c, branchId, from, to));
  }

  /** The branch and the dates the calendar is asked about. */
  private month(query: unknown, user: AuthUser) {
    const q = parse(Plan, query);
    const branchId = branchFor(q.branchId, user);
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / MS.day;
    if (!(days >= 0 && days <= 31)) throw refuse('Ask for at most a month at a time.', 'to');
    return { branchId, from: q.from, to: q.to };
  }

  /** Closes a slot nobody is booked into. */
  async close(rawId: string, user: AuthUser) {
    const { id } = parse(Id, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const s = (await c.query(`SELECT branch_id AS "branchId" FROM slots s WHERE id = $1 AND open FOR UPDATE`, [id])).rows[0];
      if (!s) throw new NotFoundException('Slot not found.');
      if ((await c.query(`SELECT ${TAKEN} AS n FROM slots s WHERE s.id = $1`, [id])).rows[0].n > 0) {
        throw new ConflictException({ message: 'Riders are booked into this slot. Cancel their bookings first.', problems: [{ code: 'SLOT_HAS_BOOKINGS', message: 'Riders are booked into this slot.' }] });
      }
      await c.query(`UPDATE slots SET open = false, closed_by_hand = true WHERE id = $1`, [id]);
      await c.query(`UPDATE occurrences SET status = $2 WHERE slot_id = $1 AND status = $3`, [id, OCCURRENCE_STATUS.CANCELLED, OCCURRENCE_STATUS.PUBLISHED]);
      await writeAudit(c, user, s.branchId, 'slots.close', 'slot', id, {});
      return { id, open: false };
    });
  }

  /**
   * Changes the time, arena, coach or places of a slot that has not started, with every ride and rider in it. All or nothing:
   * if one rider cannot come at the new time, or has no suitable horse then, nothing changes. Riders are told.
   */
  async change(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(Id, { id: rawId });
    const b = parse(Change, body);
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const s = (await c.query(
          `SELECT s.branch_id AS "branchId", s.arena_id AS "arenaId", s.coach_id AS "coachId", s.capacity, lower(s.during) AS "startsAt", upper(s.during) AS "endsAt", a.off_site AS "offSite"
             FROM slots s JOIN arenas a ON a.id = s.arena_id WHERE s.id = $1 AND s.open FOR UPDATE OF s`, [id])).rows[0] as
          { branchId: string; arenaId: string; coachId: string; capacity: number; startsAt: Date; endsAt: Date; offSite: boolean } | undefined;
        if (!s) throw new NotFoundException('Slot not found.');
        if (s.startsAt.getTime() <= Date.now()) throw cannot('SLOT_STARTED', 'This slot has already started.');

        const startsAt = b.startsAt ? new Date(b.startsAt) : s.startsAt;
        const endsAt = new Date(startsAt.getTime() + (s.endsAt.getTime() - s.startsAt.getTime()));
        if (startsAt.getTime() <= Date.now()) throw cannot('SLOT_STARTED', 'The new time has already passed.');
        const arenaId = b.arenaId ?? s.arenaId;
        const coachId = b.coachId ?? s.coachId;
        const capacity = b.capacity ?? s.capacity;
        const moved = startsAt.getTime() !== s.startsAt.getTime();
        const relocated = moved || arenaId !== s.arenaId;

        if (arenaId !== s.arenaId && s.offSite) throw cannot('RIDE_NOT_IN_SLOT', 'An outdoor slot cannot be moved to another place. Close it and open a new one.');
        if (!s.offSite) {
          const arena = await this.arena(c, arenaId, s.branchId);
          if (capacity > arena.maxCapacity) throw cannot('OVER_CAPACITY', `${arena.name} takes at most ${arena.maxCapacity} riders.`);
          if (arena.coachIds.length && !arena.coachIds.includes(coachId)) throw cannot('ARENA_COACH', `Choose one of the coaches of ${arena.name}.`);
        }
        if (coachId !== s.coachId && !(await c.query(`SELECT 1 FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE ab.branch_id = $1 AND a.id = $2 AND a.role = $3 AND a.status = 'active'`, [s.branchId, coachId, ROLE.COACH])).rowCount) {
          throw cannot('NOT_A_COACH', 'Choose a coach of this branch.');
        }

        const rides = (await c.query(`SELECT id FROM occurrences WHERE slot_id = $1 AND status = $2 ORDER BY id FOR UPDATE`, [id, OCCURRENCE_STATUS.PUBLISHED])).rows as { id: string }[];
        const booked = (await c.query(
          `SELECT b.occurrence_id AS "occurrenceId", b.rider_id AS "riderId", r.full_name AS name FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id JOIN riders r ON r.id = b.rider_id
            WHERE o.slot_id = $1 AND ${HOLDS} ORDER BY b.created_at`, [id])).rows as { occurrenceId: string; riderId: string; name: string }[];
        if (capacity < booked.length) throw cannot('BELOW_BOOKED', `${booked.length} riders are booked. Places cannot be fewer than that.`);
        if (moved && booked.length) {
          const clash = await c.query(
            `SELECT DISTINCT r.full_name AS name FROM bookings k JOIN occurrences x ON x.id = k.occurrence_id JOIN riders r ON r.id = k.rider_id
              WHERE k.rider_id = ANY($1::uuid[]) AND x.slot_id IS DISTINCT FROM $2 AND k.status IN ('pending_office_payment','confirmed','checked_in') AND x.status <> 'cancelled'
                AND x.during && tstzrange($3::timestamptz, $4::timestamptz)`,
            [booked.map((x) => x.riderId), id, startsAt, endsAt]);
          if (clash.rowCount) throw cannot('RIDER_OVERLAP', `These riders have another booking then: ${clash.rows.map((r) => r.name).join(', ')}.`);
        }

        await c.query(`UPDATE slots SET arena_id = $2, coach_id = $3, during = tstzrange($4::timestamptz, $5::timestamptz), capacity = $6 WHERE id = $1`, [id, arenaId, coachId, startsAt, endsAt, capacity]);
        const why = (await c.query(
          `SELECT coalesce(${BLOCKED}, CASE WHEN EXISTS (SELECT 1 FROM occurrences o WHERE o.slot_id IS NULL AND o.status <> 'cancelled' AND o.during && s.during AND (o.arena_id = s.arena_id OR o.coach_id = s.coach_id))
                                             THEN 'A ride is already scheduled at this time.' END) AS why FROM slots s JOIN arenas a ON a.id = s.arena_id WHERE s.id = $1`, [id])).rows[0].why as string | null;
        if (why) throw cannot('SLOT_BLOCKED', why);
        if ((await c.query(`SELECT 1 FROM slots s JOIN slots z ON z.arena_id = s.arena_id AND z.id <> s.id AND z.open AND z.during && s.during WHERE s.id = $1`, [id])).rowCount) {
          throw new ConflictException({ message: 'The coach or the arena is already taken at that time.', problems: [{ code: 'CLASH', message: 'The coach or the arena is already taken at that time.' }] });
        }
        const unfit = await c.query(
          `SELECT t.name FROM occurrences o JOIN slots s ON s.id = o.slot_id JOIN arenas a ON a.id = s.arena_id JOIN ride_types t ON t.id = o.ride_type_id
            WHERE s.id = $1 AND o.id = ANY($2::uuid[]) AND NOT (${FITS})`, [id, booked.map((x) => x.occurrenceId)]);
        if (unfit.rowCount) throw cannot('RIDE_NOT_IN_SLOT', `${unfit.rows[0].name} cannot be ridden there.`);

        // Horses are let go before the rides move, as they were put aside for the old time and place.
        if (relocated) await c.query(`DELETE FROM horse_assignments WHERE occurrence_id = ANY($1::uuid[])`, [rides.map((r) => r.id)]);
        await c.query(
          `UPDATE occurrences o SET arena_id = $2, coach_id = $3, during = tstzrange($4::timestamptz, $4::timestamptz + (upper(o.during) - lower(o.during))),
                  capacity = LEAST($5::int, coalesce(CASE WHEN t.in_arena THEN NULL ELSE t.outdoor_capacity END, $5::int))
             FROM ride_types t WHERE t.id = o.ride_type_id AND o.id = ANY($1::uuid[])`,
          [rides.map((r) => r.id), arenaId, coachId, startsAt, capacity]);
        if (relocated) {
          for (const r of rides) await this.horses.reassignFor(c, r.id, booked.filter((x) => x.occurrenceId === r.id).map((x) => x.riderId), user);
        }
        // Riders are told when the time or the place changes, not when only the coach does.
        if (relocated) {
          for (const x of booked) await queueForRider(c, x.riderId, { event: 'class.changed', branchId: s.branchId, occurrenceId: x.occurrenceId, dedupeKey: `occurrence:${x.occurrenceId}:changed:${Date.now()}:${x.riderId}`, data: {} });
        }
        await writeAudit(c, user, s.branchId, 'slots.change', 'slot', id, { from: { startsAt: s.startsAt, arenaId: s.arenaId, coachId: s.coachId, capacity: s.capacity }, to: { startsAt, arenaId, coachId, capacity } });
        return { id, ridersTold: relocated ? booked.length : 0 };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.EXCLUSION_VIOLATION) throw new ConflictException({ message: 'The coach or the arena is already taken at that time.', problems: [{ code: 'CLASH', message: 'The coach or the arena is already taken at that time.' }] });
      throw e;
    }
  }

  /** Cancels a whole slot: every booking in it is cancelled as the club's doing, riders are told, and the slot is closed. */
  async cancel(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(Id, { id: rawId });
    const b = parse(Cancel, body);
    const scoped = { branchIds: user.branchIds, role: user.role };
    const rides = await this.db.scoped(scoped, async (c) => {
      const s = (await c.query(`SELECT lower(during) AS "startsAt" FROM slots WHERE id = $1 AND open`, [id])).rows[0] as { startsAt: Date } | undefined;
      if (!s) throw new NotFoundException('Slot not found.');
      if (s.startsAt.getTime() <= Date.now()) throw cannot('SLOT_STARTED', 'This slot has already started.');
      return (await c.query(`SELECT o.id FROM occurrences o WHERE o.slot_id = $1 AND o.status = $2 AND EXISTS (SELECT 1 FROM bookings b WHERE b.occurrence_id = o.id AND ${HOLDS})`, [id, OCCURRENCE_STATUS.PUBLISHED])).rows as { id: string }[];
    });
    // Closed first, so nobody is booked in while the rides are being cancelled.
    await this.db.scoped(scoped, (c) => c.query(`UPDATE slots SET open = false, closed_by_hand = true WHERE id = $1`, [id]));
    let cancelled = 0;
    for (const r of rides) cancelled += (await this.attendance.cancelClass(r.id, b, user)).bookingsCancelled;
    await this.db.scoped(scoped, async (c) => {
      await c.query(`DELETE FROM horse_assignments a USING occurrences o WHERE o.id = a.occurrence_id AND o.slot_id = $1 AND o.status = $2`, [id, OCCURRENCE_STATUS.PUBLISHED]);
      await c.query(`UPDATE occurrences SET status = $2 WHERE slot_id = $1 AND status = $3`, [id, OCCURRENCE_STATUS.CANCELLED, OCCURRENCE_STATUS.PUBLISHED]);
      const branchId = (await c.query(`SELECT branch_id AS id FROM slots WHERE id = $1`, [id])).rows[0].id as string;
      await writeAudit(c, user, branchId, 'slots.cancel', 'slot', id, { ...b, bookings: cancelled });
    });
    return { id, bookingsCancelled: cancelled };
  }

  /** Moves one booking into another slot, keeping its ride type and payment. The ordinary reschedule rules decide. */
  async moveIn(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(Key, { id: rawId });
    const { bookingId } = parse(MoveIn, body);
    const scoped = { branchIds: user.branchIds, role: user.role };
    const ride = await this.db.scoped(scoped, async (c) => {
      // A family finds only their own riders' bookings, so nothing is prepared for anyone else's.
      const k = (await c.query(`SELECT b.rider_id AS "riderId", o.ride_type_id AS "rideTypeId", o.slot_id AS "slotId" FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id JOIN riders r ON r.id = b.rider_id
          WHERE b.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})`, [bookingId, user.role === ROLE.CUSTOMER, user.id])).rows[0] as
        { riderId: string; rideTypeId: string | null; slotId: string | null } | undefined;
      if (!k) throw new NotFoundException('Booking not found.');
      if (!k.rideTypeId) throw cannot('RIDE_NOT_IN_SLOT', 'Only a ride can be moved into a slot.');
      if (k.slotId === id) throw cannot('SAME_SESSION', 'The booking is already in this slot.');
      return this.prepare(c, id, { rideTypeId: k.rideTypeId, riderId: k.riderId, payWith: 'office' });
    });
    try {
      await this.changes.reschedule(bookingId, { occurrenceId: ride.id, scope: 'one' }, user, true);
      return { bookingId, occurrenceId: ride.id };
    } catch (e: unknown) {
      if (ride.made) {
        await this.db.scoped(scoped, (c) =>
          c.query(`UPDATE occurrences o SET status = $2 WHERE o.id = $1 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.occurrence_id = o.id)`, [ride.id, OCCURRENCE_STATUS.CANCELLED]),
        );
      }
      throw e;
    }
  }

  /** Puts the timings on a place (an arena or an outdoor place) and brings its slots into step from the day they take effect. */
  private async applyTimings(c: Tx, id: string, a: { months: number | null; until: string | null }, b: Omit<z.infer<typeof Schedule>, 'dryRun'>, result: ScheduleResult) {
    const { today, last } = await horizon(c, id, b.monthsAhead || 1);
    const from = b.from > today ? b.from : today;
    if (b.monthsAhead && from > last) throw refuse('The new timings must start within the months kept ahead.', 'from');
    const dayBefore = new Date(Date.parse(`${from}T00:00:00Z`) - MS.day).toISOString().slice(0, 10);
    const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + MS.day).toISOString().slice(0, 10);
    // Days before the change that are not made yet are made now, while the old timings still stand.
    if (a.months && a.until && next(a.until) <= dayBefore) result.created += await fill(c, id, next(a.until) > today ? next(a.until) : today, dayBefore);

    await c.query(`DELETE FROM arena_hours WHERE arena_id = $1`, [id]);
    for (const h of b.hours) await c.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,$2::time,$3::time)`, [id, h.from, h.to]);
    await c.query(`UPDATE arenas SET auto_months = $2, slot_minutes = $3, slot_weekdays = $4, hours_from = $5::date WHERE id = $1`, [id, b.monthsAhead || null, b.minutes, b.weekdays, from]);

    if (b.monthsAhead) {
      // As far as slots already go, if that is further than the months now asked for.
      const reach = (await c.query(`SELECT max((lower(s.during) AT TIME ZONE br.time_zone)::date)::text AS d FROM slots s JOIN branches br ON br.id = s.branch_id WHERE s.arena_id = $1 AND s.open`, [id])).rows[0].d as string | null;
      const to = [last, reach ?? last, a.until ?? last].sort().at(-1)!;
      for (const s of await outside(c, id, from, to)) {
        if (s.riders.length) { result.affected.push({ slotId: s.id, startsAt: s.startsAt, riders: s.riders }); continue; }
        await c.query(`UPDATE slots SET open = false WHERE id = $1`, [s.id]);
        await c.query(`DELETE FROM horse_assignments x USING occurrences o WHERE o.id = x.occurrence_id AND o.slot_id = $1 AND o.status = $2`, [s.id, OCCURRENCE_STATUS.PUBLISHED]);
        await c.query(`UPDATE occurrences SET status = $2 WHERE slot_id = $1 AND status = $3`, [s.id, OCCURRENCE_STATUS.CANCELLED, OCCURRENCE_STATUS.PUBLISHED]);
        result.removed += 1;
      }
      result.created += await fill(c, id, from, to);
      result.unavailable = await missing(c, id, from, to);
      result.until = to;
      await c.query(`UPDATE arenas SET slots_until = $2::date WHERE id = $1`, [id, to]);
    } else {
      await c.query(`UPDATE arenas SET slots_until = NULL WHERE id = $1`, [id]);
    }
    return from;
  }

  /**
   * The opening times of an outdoor ride. They belong to its place (the place name, or the ride's own name when none is given), so
   * rides with the same place name share them. Nothing is made from them until a time is booked.
   */
  async outdoorSchedule(rawRideTypeId: string, body: unknown, user: AuthUser) {
    const { id } = parse(Id, { id: rawRideTypeId });
    const b = parse(OutdoorSchedule, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const t = (await c.query(
        `SELECT branch_id AS "branchId", name, in_arena AS "inArena", location, duration_minutes AS minutes, outdoor_capacity AS capacity FROM ride_types WHERE id = $1 FOR UPDATE`, [id])).rows[0] as
        { branchId: string; name: string; inArena: boolean; location: string | null; minutes: number; capacity: number | null } | undefined;
      if (!t) throw new NotFoundException('Ride type not found.');
      if (t.inArena) throw refuse('Time slots here are for outdoor rides. An arena has its own under Arena Setup.', 'hours');
      const name = (t.location?.trim() || t.name.trim()).slice(0, 60);
      if (b.hours.length) {
        if (!t.capacity) throw refuse('Give the capacity: the calendar needs to know how many riders fit.', 'outdoorCapacity');
        if (!b.hours.some((h) => minutesOf(h.from) + t.minutes <= minutesOf(h.to))) throw refuse('The ride is longer than the time slots.', 'hours');
        if (!b.coachIds.length) throw refuse('Choose a coach: every ride needs one.', 'coachIds');
        const known = (await c.query(`SELECT count(*)::int AS n FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE ab.branch_id = $1 AND a.role = $2 AND a.status = 'active' AND a.id = ANY($3::uuid[])`, [t.branchId, ROLE.COACH, b.coachIds])).rows[0].n as number;
        if (known !== new Set(b.coachIds).size) throw refuse('Choose coaches of this branch.', 'coachIds');
      } else if (!(await c.query(`SELECT 1 FROM arenas WHERE branch_id = $1 AND off_site AND removed_at IS NULL AND lower(name) = lower($2)`, [t.branchId, name])).rowCount) {
        return { id };
      }
      const place = await this.outdoor(c, t.branchId, name, t.capacity ?? undefined);
      await c.query(`UPDATE arenas SET slot_weekdays = $2, max_capacity = coalesce($3, max_capacity) WHERE id = $1`, [place.id, b.weekdays, t.capacity]);
      await c.query(`DELETE FROM arena_hours WHERE arena_id = $1`, [place.id]);
      for (const h of b.hours) await c.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,$2::time,$3::time)`, [place.id, h.from, h.to]);
      await c.query(`DELETE FROM arena_coaches WHERE arena_id = $1`, [place.id]);
      await c.query(`INSERT INTO arena_coaches (arena_id, coach_id) SELECT $1, x FROM unnest($2::uuid[]) AS x`, [place.id, [...new Set(b.coachIds)]]);
      // The ride is booked only at its own place.
      await c.query(`UPDATE ride_types SET location = $2 WHERE id = $1`, [id, name]);
      await writeAudit(c, user, t.branchId, 'slots.schedule', 'arena', place.id, { rideTypeId: id, weekdays: b.weekdays, hours: b.hours });
      return { id };
    });
  }

  /** The free times for a ride type between two dates, for one rider when named. A family may ask only about its own riders. */
  async availability(query: unknown, user: AuthUser) {
    const q = parse(Free, query);
    const branchId = branchFor(q.branchId, user);
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / MS.day;
    if (!(days >= 0 && days <= 62)) throw refuse('Ask for at most two months at a time.', 'to');
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      if (user.role === ROLE.CUSTOMER) await this.ownRider(c, q.riderId, user);
      const type = (await c.query(`SELECT id, name, round(price_minor * (100 - discount_percent) / 100.0)::int AS "priceMinor", duration_minutes AS "durationMinutes", package_adjust AS "packageAdjust" FROM ride_types WHERE id = $1`, [q.rideTypeId])).rows[0];
      const times = await freeTimes(c, { ...q, branchId });
      const reason = !times.length && q.riderId ? await whyNoArena(c, { branchId, rideTypeId: q.rideTypeId, riderId: q.riderId }, user.role === ROLE.CUSTOMER) : null;
      return { times: oneEachTime(times).map((t) => ({ ...t, blocked: null, rideTypes: [type] })), reason, lastDay: (await loadPolicy(c, branchId)).bookUntil };
    });
  }

  private async ownRider(c: Tx, riderId: string | undefined, user: AuthUser) {
    if (!riderId || !(await c.query(`SELECT 1 FROM riders r WHERE r.id = $1 AND ${OWNS_RIDER('r', '$2')}`, [riderId, user.id])).rowCount) throw new NotFoundException('Rider not found.');
  }

  /**
   * The slot a booking goes into: the one named, or one written now for a free time that nobody had booked. A time several arenas
   * have is named "any": the rider then goes to the one being filled.
   */
  private async slotFor(c: Tx, key: string, rideTypeId: string, riderId: string): Promise<string> {
    const [named, at, minutes, any] = key.split('_');
    if (!at) return key;
    const startsAt = new Date(Number(at));
    const a = (await c.query(`SELECT a.branch_id AS "branchId", ($2::timestamptz AT TIME ZONE br.time_zone)::date::text AS date FROM arenas a JOIN branches br ON br.id = a.branch_id WHERE a.id = $1`, [named, startsAt])).rows[0] as { branchId: string; date: string } | undefined;
    if (!a) throw new NotFoundException('Slot not found.');
    const then = (await freeTimes(c, { branchId: a.branchId, rideTypeId, riderId, from: a.date, to: a.date, ignoreRiderClash: true }))
      .filter((t) => t.startsAt.getTime() === startsAt.getTime() && (t.endsAt.getTime() - t.startsAt.getTime()) / MS.minute === Number(minutes));
    const free = any ? then.sort(fillFirst)[0] : then.find((t) => t.arenaId === named);
    if (!free) throw cannot('SLOT_BLOCKED', 'This time is no longer free: the place, the coach or a suitable horse is taken.');
    if (!free.id.includes('_')) return free.id; // riders are already in it
    const arenaId = free.arenaId;
    // Empty slots left at this time are put away, so they do not hold the coach.
    const empty = (await c.query(
      `SELECT s.id FROM slots s WHERE s.open AND s.during && tstzrange($1::timestamptz, $2::timestamptz) AND (s.coach_id = $3 OR (s.arena_id = $4 AND s.during = tstzrange($1::timestamptz, $2::timestamptz)))
          AND ${TAKEN} = 0 FOR UPDATE OF s`, [free.startsAt, free.endsAt, free.coachId, arenaId])).rows.map((r) => r.id as string);
    if (empty.length) {
      await c.query(`UPDATE slots SET open = false WHERE id = ANY($1::uuid[])`, [empty]);
      await c.query(`UPDATE occurrences SET status = $2 WHERE slot_id = ANY($1::uuid[]) AND status = $3`, [empty, OCCURRENCE_STATUS.CANCELLED, OCCURRENCE_STATUS.PUBLISHED]);
    }
    try {
      return (await c.query(
        `INSERT INTO slots (branch_id, arena_id, coach_id, during, capacity, extra) SELECT $1, a.id, $3, tstzrange($4::timestamptz, $5::timestamptz), a.max_capacity, true FROM arenas a WHERE a.id = $2 RETURNING id`,
        [a.branchId, arenaId, free.coachId, free.startsAt, free.endsAt])).rows[0].id as string;
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.EXCLUSION_VIOLATION) throw cannot('SLOT_BLOCKED', 'This time has just been taken. Please choose another.');
      throw e;
    }
  }

  /**
   * Saves an arena's timings and keeps its slots in step from the day they take effect: empty slots the timings no longer ask for are
   * removed, new times are made, and a slot with riders is never moved or removed, only listed so staff can decide.
   */
  async schedule(rawArenaId: string, body: unknown, user: AuthUser) {
    const { id } = parse(Id, { id: rawArenaId });
    const b = parse(Schedule, body);
    const result: ScheduleResult = { created: 0, removed: 0, unavailable: 0, until: null, affected: [] };
    try {
      await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const a = (await c.query(
          `SELECT branch_id AS "branchId", name, active, auto_months AS months, slots_until::text AS until,
                  EXISTS (SELECT 1 FROM arena_coaches x WHERE x.arena_id = arenas.id) AS coached
             FROM arenas WHERE id = $1 AND removed_at IS NULL AND NOT off_site FOR UPDATE`, [id])).rows[0] as
          { branchId: string; name: string; active: boolean; months: number | null; until: string | null; coached: boolean } | undefined;
        if (!a) throw new NotFoundException('Arena not found.');
        if (b.monthsAhead) {
          if (!a.active) throw cannot('ARENA_INACTIVE', `${a.name} is not active.`);
          if (!a.coached) throw cannot('NO_COACH', `Assign a coach to ${a.name} first: every slot needs one.`);
          if (!b.hours.length) throw refuse('Give the arena timings.', 'hours');
          if (!b.hours.some((h) => minutesOf(h.from) + b.minutes <= minutesOf(h.to))) throw refuse('No slot fits inside those hours.', 'minutes');
        }
        const from = await this.applyTimings(c, id, a, b, result);
        if (b.dryRun) throw UNDO;
        await writeAudit(c, user, a.branchId, 'slots.schedule', 'arena', id, { monthsAhead: b.monthsAhead, minutes: b.minutes, weekdays: b.weekdays, hours: b.hours, from, created: result.created, removed: result.removed, affected: result.affected.length });
      });
    } catch (e: unknown) {
      if (e !== UNDO) throw e;
    }
    return result;
  }

  /**
   * Books a rider into a slot for one ride type. The ride of that type in this slot is made if it is the first; the ordinary booking rules then
   * decide, setting aside a horse that suits the rider (staff may swap it up to the ride). No suitable horse means no booking.
   */
  async book(rawId: string, body: unknown, user: AuthUser, seriesId?: string, elsePayAtOffice?: boolean) {
    const { id } = parse(Key, { id: rawId });
    const b = parse(Book, body);
    const scoped = { branchIds: user.branchIds, role: user.role };
    // A family books only its own riders, and may always pay for the ride when it comes.
    const later = user.role === ROLE.CUSTOMER || b.payAtSession === true;
    const ride = await this.db.scoped(scoped, async (c) => {
      if (user.role === ROLE.CUSTOMER) await this.ownRider(c, b.riderId, user);
      return this.prepare(c, id, b);
    });
    try {
      const create = (payWith: 'package' | 'office') => this.bookings.create({ occurrenceId: ride.id, riderId: b.riderId, payWith, ...(payWith === 'package' ? { packageId: b.packageId } : later ? { payAtSession: true } : {}) }, user, seriesId);
      let payWith = b.payWith;
      const made = await create(payWith).catch((e: unknown) => {
        if (!elsePayAtOffice || payWith !== 'package' || !onlyShortOfRides(e)) throw e;
        payWith = 'office';
        return create(payWith);
      });
      return { ...made, occurrenceId: ride.id, payWith };
    } catch (e: unknown) {
      // A ride made for this booking alone is taken away again, so no empty ride is left on the calendar.
      if (ride.made) {
        await this.db.scoped(scoped, (c) =>
          c.query(`UPDATE occurrences o SET status = $2 WHERE o.id = $1 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.occurrence_id = o.id)`, [ride.id, OCCURRENCE_STATUS.CANCELLED]),
        );
      }
      throw e;
    }
  }

  /**
   * Several slots at once (Book sessions, Weekly plan). They are one set, so the coming ones can be cancelled together.
   * Each is booked on its own, earliest first as sent; one that is refused says why and does not stop the others.
   */
  async bookMany(body: unknown, user: AuthUser) {
    const { slotIds, elsePayAtOffice, weekly, ...b } = parse(BookMany, body);
    const seriesId = slotIds.length > 1 ? randomUUID() : undefined;
    // holdExpiresAt: how long an unpaid place is kept, so the desk can say so.
    const results: { arenaName?: string; slotId: string; status: string; message: string | null; holdExpiresAt?: unknown; bookingId?: string; priceMinor?: number; payWith?: string }[] = [];
    for (const slotId of slotIds) {
      try {
        const made = await this.book(slotId, b, user, seriesId, elsePayAtOffice);
        // The booking and its price, so the desk can record the money for it at once.
        const { priceMinor, arenaName } = (await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => (await c.query(`SELECT o.price_minor AS "priceMinor", a.name AS "arenaName" FROM occurrences o JOIN arenas a ON a.id = o.arena_id WHERE o.id = $1`, [made.occurrenceId])).rows[0])) as { priceMinor: number; arenaName: string };
        if (weekly) await this.db.scoped({ branchIds: user.branchIds, role: user.role }, (c) => c.query(`UPDATE bookings SET weekly = true WHERE id = $1`, [made.id]));
        results.push({ slotId, status: made.status, message: null, holdExpiresAt: made.holdExpiresAt ?? null, bookingId: made.id, priceMinor, payWith: made.payWith, arenaName });
      } catch (e: unknown) {
        if (!(e instanceof HttpException)) throw e;
        const r = e.getResponse() as { message?: string; problems?: { message?: string }[] } | string;
        const why = typeof r === 'string' ? r : r.problems?.map((p) => p.message).filter(Boolean).join(' ') || r.message || e.message;
        results.push({ slotId, status: 'failed', message: why });
      }
    }
    return { results };
  }

  private async prepare(c: Tx, key: string, b: z.infer<typeof Book>): Promise<{ id: string; made: boolean }> {
    const slotId = await this.slotFor(c, key, b.rideTypeId, b.riderId);
    const s = (
      await c.query(
        `SELECT s.branch_id AS "branchId", s.arena_id AS "arenaId", s.coach_id AS "coachId", s.capacity, lower(s.during) AS "startsAt", ${TAKEN} AS booked, ${BLOCKED} AS blocked
           FROM slots s JOIN arenas a ON a.id = s.arena_id WHERE s.id = $1 AND s.open FOR UPDATE OF s`,
        [slotId],
      )
    ).rows[0] as { branchId: string; arenaId: string; coachId: string; capacity: number; startsAt: Date; booked: number; blocked: string | null } | undefined;
    if (!s) throw new NotFoundException('Slot not found.');
    if (s.startsAt.getTime() <= Date.now()) throw cannot('SLOT_STARTED', 'This slot has already started.');
    if (s.blocked) throw cannot('SLOT_BLOCKED', s.blocked);
    if (s.booked >= s.capacity) throw cannot('SLOT_FULL', 'This slot is full.');
    const fits = (await c.query(`SELECT CASE WHEN t.in_arena THEN NULL ELSE t.outdoor_capacity END AS capacity FROM slots s JOIN arenas a ON a.id = s.arena_id JOIN ride_types t ON ${FITS} WHERE s.id = $1 AND t.id = $2`, [slotId, b.rideTypeId])).rows[0] as { capacity: number | null } | undefined;
    if (!fits) throw cannot('RIDE_NOT_IN_SLOT', 'That ride cannot be booked into this slot.');
    if (!(await c.query(`SELECT 1 FROM riders WHERE id = $1 AND branch_id = $2`, [b.riderId, s.branchId])).rowCount) throw new NotFoundException('Rider not found.');

    let occurrenceId = (await c.query(`SELECT id FROM occurrences WHERE slot_id = $1 AND ride_type_id = $2 AND status = $3`, [slotId, b.rideTypeId, OCCURRENCE_STATUS.PUBLISHED])).rows[0]?.id as string | undefined;
    const made = !occurrenceId;
    if (!occurrenceId) {
      const capacity = Math.min(s.capacity, fits.capacity ?? s.capacity);
      const startsAt = s.startsAt.toISOString();
      // The ride takes its name, level, price, length and rules from the ride type, as every ride does.
      const ride = await this.rides.fromType({ rideTypeId: b.rideTypeId, startsAt, capacity, status: OCCURRENCE_STATUS.DRAFT })(c, s.branchId, { arenaId: s.arenaId } as never);
      const spec = ride.spec as { title: string; minLevel: string; priceMinor: number; endsAt: string };
      occurrenceId = (
        await c.query(
          `INSERT INTO occurrences (branch_id, title, format, min_level, arena_id, coach_id, during, capacity, price_minor, status, allow_overlap, ride_type_id, min_age_years, slot_id)
           VALUES ($1,$2,$3,$4,$5,$6,tstzrange($7::timestamptz,$8::timestamptz),$9,$10,$11,true,$12,$13,$14) RETURNING id`,
          [s.branchId, spec.title, RIDE_FORMAT, spec.minLevel, s.arenaId, s.coachId, startsAt, spec.endsAt, capacity, spec.priceMinor, OCCURRENCE_STATUS.PUBLISHED, ride.rideTypeId, ride.minAgeYears, slotId],
        )
      ).rows[0].id as string;
      const extra = ride.extra ?? {};
      const cols = Object.keys(extra); // names come from the ride service, never from the caller
      if (cols.length) await c.query(`UPDATE occurrences SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [occurrenceId, ...cols.map((k) => extra[k])]);
    }

    return { id: occurrenceId, made };
  }
}
