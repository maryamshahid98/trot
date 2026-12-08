import { ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { checkHorse, MS } from '@saddlio/domain';
import type { Horse, Level, Occurrence, Reason } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { lockOccurrence, LIVE, toOccurrence } from '../bookings/core.ts';
import type { Tx } from '../bookings/core.ts';
import { loadPolicy } from '../common/policy.ts';
import { writeAudit } from '../common/audit.ts';
import { dayKeyFor, epochMs } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, ENTITY, HORSE_FINAL_STATUSES, HORSE_PROBLEM, HORSE_STATUS, LIMITS, OCCURRENCE_STATUS, OVERRIDABLE_HORSE_CODES, PG_ERROR, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { AssignHorse, AssignmentParams, FreeQuery, IdParam, ReplaceAll, ReplaceHorse, SuggestQuery } from './horses.schemas.ts';
import { pgErrorCode } from '../common/errors.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
/** Thrown at the end of a preview to roll the transaction back; carries what the preview found. */
class PreviewDone extends Error {
  constructor(readonly result: unknown) {
    super('preview');
  }
}
const iso = (ms: number) => new Date(ms).toISOString();
const isManager = (u: AuthUser) => u.role === ROLE.MANAGER || u.role === ROLE.OWNER;
/** A class as the horse rules see it: with its branch, and its ride type when it is a ride. */
type ClassOcc = Occurrence & { branchId: string; rideTypeId: string | null };
/** Horses that are not limited to certain ride types, or are approved for this one. `n` is the parameter holding the ride type; null for a class. */
const rideTypeOk = (n: number) => `($${n}::uuid IS NULL OR NOT EXISTS (SELECT 1 FROM horse_ride_types r WHERE r.horse_id = h.id) OR EXISTS (SELECT 1 FROM horse_ride_types r WHERE r.horse_id = h.id AND r.ride_type_id = $${n}))`;
const WINDOW = 8 * MS.day; // enough to see the same club week and the neighbouring days

@Injectable()
export class AssignmentsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /** The class, locked. A coach finds only their own classes; a closed class can no longer be changed. */
  private async openClass(c: Tx, rawId: string, user: AuthUser, now: number) {
    const { id } = parse(IdParam, { id: rawId });
    const row = await lockOccurrence(c, id);
    if (!row || (user.role === ROLE.COACH && row.coachId !== user.id)) throw new NotFoundException('Class not found.');
    const occ = toOccurrence(row) as ClassOcc;
    occ.branchId = row.branchId;
    occ.rideTypeId = (row as { rideTypeId?: string | null }).rideTypeId ?? null;
    // A draft can be given its horses before it is published.
    const open = (occ.status === OCCURRENCE_STATUS.DRAFT || occ.status === OCCURRENCE_STATUS.PUBLISHED || occ.status === OCCURRENCE_STATUS.IN_PROGRESS) && now < occ.endsAt;
    return { occ, open };
  }

  private async horseFor(c: Tx, horseId: string, lock: boolean): Promise<Horse | undefined> {
    const h = (
      await c.query(
        `SELECT h.id, h.status, h.suitable_levels::text[] AS "suitableLevels", h.levels::text[] AS levels, ARRAY(SELECT r.ride_type_id::text FROM horse_ride_types r WHERE r.horse_id = h.id) AS "rideTypeIds",
                h.max_rider_weight_kg AS "maxRiderWeightKg", h.min_rider_age AS "minRiderAge", h.formats::text[] AS formats, h.max_sessions_per_day AS "maxSessionsPerDay", h.max_sessions_per_week AS "maxSessionsPerWeek", h.min_rest_minutes AS "minRestMinutes"
           FROM horses h WHERE h.id = $1${lock ? ' FOR UPDATE OF h' : ''}`,
        [horseId],
      )
    ).rows[0];
    if (!h) return undefined;
    // An empty limit in the database is "no limit" to the rules.
    return Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) as unknown as Horse;
  }

  /** Every workload and suitability rule for one horse and one class, returned together. */
  private async reasonsFor(c: Tx, occ: ClassOcc, horse: Horse, riderLevels: string[], now: number, riderId?: string): Promise<Reason[]> {
    // The weight and age of whoever will ride: the named rider, or everyone booked.
    const riders = (
      await c.query(
        `SELECT r.weight_kg AS "weightKg", extract(year FROM age(to_timestamp($4::double precision / 1000), r.date_of_birth))::int AS "ageYears" FROM riders r
          WHERE CASE WHEN $2::uuid IS NOT NULL THEN r.id = $2 ELSE EXISTS (SELECT 1 FROM bookings k WHERE k.rider_id = r.id AND k.occurrence_id = $1 AND k.status = ANY($3::booking_status[])) END`,
        [occ.id, riderId ?? null, LIVE, occ.startsAt],
      )
    ).rows.map((r) => ({ weightKg: r.weightKg ?? undefined, ageYears: r.ageYears as number }));
    const rows = (
      await c.query(
        `SELECT ha.occurrence_id AS "occurrenceId", ha.horse_id AS "horseId", ${epochMs('lower(ha.during)')} AS "startsAt", ${epochMs('upper(ha.during)')} AS "endsAt"
           FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id
          WHERE ha.horse_id = $1 AND o.status <> $4 AND ha.during && tstzrange($2::timestamptz, $3::timestamptz)`,
        [horse.id, iso(occ.startsAt - WINDOW), iso(occ.endsAt + WINDOW), OCCURRENCE_STATUS.CANCELLED],
      )
    ).rows;
    const tz = (await c.query(`SELECT time_zone FROM branches WHERE id = $1`, [occ.branchId])).rows[0]?.time_zone as string;
    void now;
    // A horse works in an arena when they share a level.
    const arenaLevels = ((await c.query(`SELECT supported_levels::text[] AS levels FROM arenas WHERE id = $1`, [occ.arenaId])).rows[0]?.levels ?? undefined) as Level[] | undefined;
    return checkHorse({
      horse, occurrence: occ, arenaLevels, rideTypeId: occ.rideTypeId, riders, riderLevels: riderLevels as Level[], policy: await loadPolicy(c, occ.branchId), dayKeyOf: dayKeyFor(tz),
      assignments: rows.map((a) => ({ horseId: a.horseId, occurrenceId: a.occurrenceId, startsAt: Number(a.startsAt), endsAt: Number(a.endsAt) })),
    }).reasons;
  }

  async list(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const occ = (await c.query(`SELECT id, coach_id AS "coachId" FROM occurrences WHERE id = $1`, [id])).rows[0];
      if (!occ || (user.role === ROLE.COACH && occ.coachId !== user.id)) throw new NotFoundException('Class not found.');
      const rows = (
        await c.query(
          `SELECT ha.id, ha.horse_id AS "horseId", h.name AS "horseName", h.status AS "horseStatus", ha.rider_id AS "riderId", r.full_name AS "riderName"
             FROM horse_assignments ha JOIN horses h ON h.id = ha.horse_id LEFT JOIN riders r ON r.id = ha.rider_id WHERE ha.occurrence_id = $1 ORDER BY h.name`,
          [id],
        )
      ).rows;
      return { assignments: rows };
    });
  }

  async assign(rawId: string, body: unknown, user: AuthUser) {
    const b = parse(AssignHorse, body);
    const now = Date.now();
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const { occ, open } = await this.openClass(c, rawId, user, now);
        if (!open) throw new ConflictException(problem('This class is closed, so its horses can no longer be changed.', HORSE_PROBLEM.CLASS_CLOSED));
        return this.put(c, occ, b, user, now);
      });
    } catch (e: unknown) {
      throw this.dbError(e);
    }
  }

  /** Swaps the horse on one assignment. If the new horse cannot be used, the old one stays where it was. */
  async replace(rawId: string, rawAssignmentId: string, body: unknown, user: AuthUser) {
    const { assignmentId } = parse(AssignmentParams, { id: rawId, assignmentId: rawAssignmentId });
    const b = parse(ReplaceHorse, body);
    const now = Date.now();
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const { occ, open } = await this.openClass(c, rawId, user, now);
        return this.swap(c, occ, open, assignmentId, b, user, now);
      });
    } catch (e: unknown) {
      throw this.dbError(e);
    }
  }

  /** Takes the old horse off one assignment and puts another on, with every rule for assigning by hand. The caller holds the class lock. */
  private async swap(c: Tx, occ: ClassOcc, open: boolean, assignmentId: string, b: ReturnType<typeof ReplaceHorse.parse>, user: AuthUser, now: number, bulk = false) {
    const old = (await c.query(`SELECT horse_id AS "horseId", rider_id AS "riderId" FROM horse_assignments WHERE id = $1 AND occurrence_id = $2 FOR UPDATE`, [assignmentId, occ.id])).rows[0];
    if (!old) throw new NotFoundException(problem('That assignment was not found.', HORSE_PROBLEM.ASSIGNMENT_NOT_FOUND));
    if (!open) throw new ConflictException(problem('This class is closed, so its horses can no longer be changed.', HORSE_PROBLEM.CLASS_CLOSED));
    // The new horse goes to the same rider, unless that rider is no longer booked.
    const stillBooked = old.riderId && (await c.query(`SELECT 1 FROM bookings WHERE occurrence_id = $1 AND rider_id = $2 AND status = ANY($3::booking_status[])`, [occ.id, old.riderId, LIVE])).rowCount;
    await c.query(`DELETE FROM horse_assignments WHERE id = $1`, [assignmentId]);
    await writeAudit(c, user, occ.branchId, AUDIT.HORSE_UNASSIGN, ENTITY.ASSIGNMENT, assignmentId, { occurrenceId: occ.id, horseId: old.horseId, riderId: old.riderId, replacedBy: b.horseId, ...(bulk ? { bulk: true } : {}) });
    return this.put(c, occ, { ...b, riderId: stillBooked ? (old.riderId as string) : undefined }, user, now);
  }

  /** The plain-words reason a refused change gives, or undefined when the error is not a refusal (a real fault, which must not be hidden). */
  private whyNot(e: unknown): string | undefined {
    const err = this.dbError(e);
    if (!(err instanceof HttpException)) return undefined;
    const body = err.getResponse();
    const problems = typeof body === 'object' && body !== null && 'problems' in body && Array.isArray(body.problems) ? (body.problems as { message?: string }[]) : [];
    const text = problems.map((p) => p.message).filter(Boolean).join(' ');
    return text || err.message;
  }

  /**
   * Replaces a horse that cannot work on all its upcoming sessions in one go: with one named horse, or with whichever fit horse suits each
   * session (the least worked that week first). Each session is checked by the same rules as a single swap and is its own step, so a session
   * that cannot be covered keeps the old horse and is reported with the reason, and the others still go through. With `preview` the whole
   * thing runs and is then rolled back, so what is shown is exactly what would happen.
   */
  async replaceAll(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(ReplaceAll, body);
    const now = Date.now();
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const old = (
          await c.query(`SELECT h.id, h.name, h.status::text AS status, h.branch_id AS "branchId", br.time_zone AS tz FROM horses h JOIN branches br ON br.id = h.branch_id WHERE h.id = $1 FOR UPDATE OF h`, [id])
        ).rows[0];
        if (!old) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
        if (old.status === HORSE_STATUS.AVAILABLE) throw new ConflictException(problem('This horse is fit for work. Mark it unfit first, or change a single session by hand.', HORSE_PROBLEM.HORSE_STILL_FIT));

        let chosen: { id: string; name: string } | undefined;
        if (b.horseId) {
          const n = (await c.query(`SELECT id, name, branch_id AS "branchId", status::text AS status FROM horses WHERE id = $1`, [b.horseId])).rows[0];
          if (!n) throw new NotFoundException(problem('The replacement horse was not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
          if (n.id === old.id) throw new UnprocessableEntityException(problem('A horse cannot replace itself.', HORSE_PROBLEM.REPLACEMENT_INVALID));
          if (n.branchId !== old.branchId) throw new UnprocessableEntityException(problem('The replacement must be a horse of the same club.', HORSE_PROBLEM.REPLACEMENT_INVALID));
          if (n.status !== HORSE_STATUS.AVAILABLE) throw new UnprocessableEntityException(problem(`${n.name} is not available for work.`, HORSE_PROBLEM.REPLACEMENT_INVALID));
          chosen = { id: n.id, name: n.name };
        }

        const found = (
          await c.query(
            `SELECT ha.id AS "assignmentId", o.id AS "occurrenceId", o.title, lower(o.during) AS "startsAt", r.full_name AS "riderName",
                    ($3::date IS NOT NULL AND lower(o.during) >= (($3::date + 1)::timestamp AT TIME ZONE $4)) AS later
               FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id LEFT JOIN riders r ON r.id = ha.rider_id
              WHERE ha.horse_id = $1 AND upper(o.during) > now() AND o.status = ANY($2::occurrence_status[]) AND ($5::uuid IS NULL OR o.coach_id = $5)
              ORDER BY lower(o.during) LIMIT $6`,
            [id, [OCCURRENCE_STATUS.DRAFT, OCCURRENCE_STATUS.PUBLISHED, OCCURRENCE_STATUS.IN_PROGRESS], b.until ?? null, old.tz, user.role === ROLE.COACH ? user.id : null, LIMITS.horseUpcomingMax + 1],
          )
        ).rows as { assignmentId: string; occurrenceId: string; title: string; startsAt: string; riderName: string | null; later: boolean }[];
        const more = found.length > LIMITS.horseUpcomingMax;
        const sessions = found.slice(0, LIMITS.horseUpcomingMax);

        const replaced: unknown[] = [];
        const skipped: unknown[] = [];
        for (const s of sessions.filter((x) => !x.later)) {
          const shown = { assignmentId: s.assignmentId, occurrenceId: s.occurrenceId, title: s.title, startsAt: s.startsAt, riderName: s.riderName };
          await c.query('SAVEPOINT bulk_session');
          try {
            const { occ, open } = await this.openClass(c, s.occurrenceId, user, now);
            const candidates = chosen ? [chosen] : await this.candidatesFor(c, occ, old.id);
            if (candidates.length === 0) throw new UnprocessableEntityException(problem('No other fit horse suited to the levels of this arena is free at this time.', HORSE_PROBLEM.NO_REPLACEMENT));
            let given: { id: string; name: string } | undefined;
            let lastWhy = '';
            for (const cand of candidates) {
              await c.query('SAVEPOINT bulk_try');
              try {
                await this.swap(c, occ, open, s.assignmentId, { horseId: cand.id }, user, now, true);
                await c.query('RELEASE SAVEPOINT bulk_try');
                given = cand;
                break;
              } catch (e) {
                await c.query('ROLLBACK TO SAVEPOINT bulk_try');
                await c.query('RELEASE SAVEPOINT bulk_try');
                const why = this.whyNot(e);
                if (why === undefined) throw e;
                lastWhy = chosen ? why : `${cand.name}: ${why}`;
              }
            }
            // With one named horse the answer is its own reason; with several tried, say which one the reason is about.
            if (!given) throw new UnprocessableEntityException(problem(chosen ? lastWhy : `No fit horse could take this session. Last tried, ${lastWhy}`, HORSE_PROBLEM.NO_REPLACEMENT));
            await c.query('RELEASE SAVEPOINT bulk_session');
            replaced.push({ ...shown, horseId: given.id, horseName: given.name });
          } catch (e) {
            await c.query('ROLLBACK TO SAVEPOINT bulk_session');
            await c.query('RELEASE SAVEPOINT bulk_session');
            const why = this.whyNot(e);
            if (why === undefined) throw e;
            skipped.push({ ...shown, reason: why });
          }
        }
        const result = {
          horse: { id: old.id as string, name: old.name as string, status: old.status as string },
          preview: b.preview, replaced, skipped, leftAlone: sessions.filter((x) => x.later).length, more,
        };
        // A preview has done all the work; undo it so nothing is kept.
        if (b.preview) throw new PreviewDone(result);
        return result;
      });
    } catch (e: unknown) {
      if (e instanceof PreviewDone) return e.result;
      throw this.dbError(e);
    }
  }

  /** Horses that could take this session in place of another: fit, sharing a level with its arena, nothing else at that time, the one with the fewest upcoming sessions first, so a run of replacements is shared out. */
  private async candidatesFor(c: Tx, occ: ClassOcc, notHorseId: string): Promise<{ id: string; name: string }[]> {
    return (
      await c.query(
        `SELECT h.id, h.name FROM horses h JOIN arenas ar ON ar.id = $3 AND h.levels && ar.supported_levels
          WHERE h.branch_id = $1 AND h.status = $2 AND h.id <> $6 AND ${rideTypeOk(7)}
            AND NOT EXISTS (SELECT 1 FROM horse_assignments a JOIN occurrences o ON o.id = a.occurrence_id WHERE a.horse_id = h.id AND o.status <> 'cancelled' AND a.during && tstzrange($4::timestamptz, $5::timestamptz))
          ORDER BY (SELECT count(*) FROM horse_assignments a WHERE a.horse_id = h.id AND upper(a.during) > now()), h.name
          LIMIT ${LIMITS.horseReplaceCandidates}`,
        [occ.branchId, HORSE_STATUS.AVAILABLE, occ.arenaId, iso(occ.startsAt), iso(occ.endsAt), notHorseId, occ.rideTypeId],
      )
    ).rows as { id: string; name: string }[];
  }

  /** For each session: the horse the rider already has, and those still free for them. Booking gives the first. */
  async freeFor(query: unknown, user: AuthUser) {
    const q = parse(FreeQuery, query);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const rider = (await c.query(`SELECT weight_kg IS NULL AS "noWeight" FROM riders WHERE id = $1`, [q.riderId])).rows[0];
      if (!rider) throw new NotFoundException('Rider not found.');
      const sessions = (
        await c.query(
          `SELECT o.id, (SELECT h.name FROM horse_assignments a JOIN horses h ON h.id = a.horse_id WHERE a.occurrence_id = o.id AND a.rider_id = $1 LIMIT 1) AS mine,
                  array(SELECT f.horse_name FROM free_horses(o.id, $1) f) AS free
             FROM occurrences o WHERE o.id = ANY($2::uuid[])`,
          [q.riderId, q.ids],
        )
      ).rows;
      // Most horses have a weight limit, so a missing weight is the usual reason none can be given.
      return { sessions: sessions.map((s) => ({ ...s, needsWeight: rider.noWeight === true && !s.mine && !s.free.length })) };
    });
  }

  /** The upcoming classes and rides a horse is down for, drafts included. A coach sees only their own. */
  async upcoming(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      if (!(await c.query(`SELECT 1 FROM horses WHERE id = $1`, [id])).rowCount) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      const upcoming = (
        await c.query(
          `SELECT ha.id AS "assignmentId", o.id AS "occurrenceId", o.title, lower(o.during) AS "startsAt", o.status, ar.name AS "arenaName", ha.rider_id AS "riderId", r.full_name AS "riderName",
                  (SELECT count(*)::int FROM bookings k WHERE k.occurrence_id = o.id AND (k.status IN ('confirmed', 'checked_in') OR (k.status = 'pending_office_payment' AND k.hold_expires_at > now()))) AS booked,
                  (SELECT count(DISTINCT z.horse_id)::int FROM horse_assignments z JOIN horses x ON x.id = z.horse_id WHERE z.occurrence_id = o.id AND z.horse_id <> $1 AND x.status = 'available') AS "otherHorses",
                  array(SELECT z.horse_id FROM horse_assignments z WHERE z.occurrence_id = o.id) AS "horseIds"
             FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id JOIN arenas ar ON ar.id = o.arena_id LEFT JOIN riders r ON r.id = ha.rider_id
            WHERE ha.horse_id = $1 AND upper(o.during) > now() AND o.status = ANY($2::occurrence_status[]) AND ($3::uuid IS NULL OR o.coach_id = $3)
            ORDER BY lower(o.during) LIMIT $4`,
          [id, [OCCURRENCE_STATUS.DRAFT, OCCURRENCE_STATUS.PUBLISHED, OCCURRENCE_STATUS.IN_PROGRESS], user.role === ROLE.COACH ? user.id : null, LIMITS.horseUpcomingMax],
        )
      ).rows;
      return { upcoming };
    });
  }

  private dbError(e: unknown) {
    // The database is the last line of defence if two people give the same horse to two classes at the same moment.
    if (pgErrorCode(e) === PG_ERROR.EXCLUSION_VIOLATION) return new ConflictException(problem('That horse was just given to another class at this time.', HORSE_PROBLEM.HORSE_BUSY));
    if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) return new ConflictException(problem('That rider already has a horse for this class.', HORSE_PROBLEM.RIDER_HAS_HORSE));
    return e;
  }

  /** Checks one horse against one class and puts it there. The caller holds the class lock. */
  private async put(c: Tx, occ: ClassOcc, b: ReturnType<typeof AssignHorse.parse>, user: AuthUser, now: number) {
    // The rider must be in the class, and rides one horse at a time.
    let riderLevels: string[];
    if (b.riderId) {
      const r = (
        await c.query(
          `SELECT r.level FROM riders r WHERE r.id = $1 AND EXISTS (SELECT 1 FROM bookings bk WHERE bk.rider_id = r.id AND bk.occurrence_id = $2 AND bk.status = ANY($3::booking_status[]))`,
          [b.riderId, occ.id, LIVE],
        )
      ).rows[0];
      if (!r) throw new UnprocessableEntityException(problem('That rider is not booked into this class.', HORSE_PROBLEM.RIDER_NOT_IN_CLASS));
      const has = (await c.query(`SELECT id, auto_given AS "autoGiven" FROM horse_assignments WHERE occurrence_id = $1 AND rider_id = $2`, [occ.id, b.riderId])).rows[0];
      if (has && !has.autoGiven) throw new ConflictException(problem('That rider already has a horse for this class. Remove it first to change.', HORSE_PROBLEM.RIDER_HAS_HORSE));
      // One the booking gave by itself goes back to the session's free horses; if the new one is refused, nothing changes.
      if (has) await c.query(`UPDATE horse_assignments SET rider_id = NULL, auto_given = false WHERE id = $1`, [has.id]);
      riderLevels = [r.level];
    } else {
      riderLevels = (
        await c.query(`SELECT DISTINCT r.level FROM bookings bk JOIN riders r ON r.id = bk.rider_id WHERE bk.occurrence_id = $1 AND bk.status = ANY($2::booking_status[])`, [occ.id, LIVE])
      ).rows.map((x) => x.level);
    }

    // A horse already on the session with nobody on it can be given to a rider; otherwise it is taken.
    const on = (await c.query(`SELECT id, rider_id AS "riderId" FROM horse_assignments WHERE occurrence_id = $1 AND horse_id = $2`, [occ.id, b.horseId])).rows[0];
    if (on && (!b.riderId || on.riderId)) throw new ConflictException(problem('This horse is already on this session.', HORSE_PROBLEM.HORSE_BUSY));

    // Lock the horse so two people planning its week at the same moment count its sessions one after the other.
    const horse = await this.horseFor(c, b.horseId, true);
    if (!horse) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));

    const reasons = await this.reasonsFor(c, occ, horse, riderLevels, now, b.riderId);
    let overridden = false;
    if (reasons.length > 0) {
      if (!b.override) throw new UnprocessableEntityException({ message: 'This horse cannot be used for this class.', problems: reasons });
      if (!isManager(user)) throw new ForbiddenException('Only a manager can knowingly go past a horse workload limit.');
      const hard = reasons.filter((r) => !(OVERRIDABLE_HORSE_CODES as readonly string[]).includes(r.code));
      if (hard.length > 0) throw new UnprocessableEntityException({ message: 'Safety rules cannot be overridden.', problems: hard.map((r) => ({ ...r, notOverridable: true })) });
      overridden = true;
    }

    const ins = (
      on
        ? await c.query(`UPDATE horse_assignments SET rider_id = $2 WHERE id = $1 RETURNING id`, [on.id, b.riderId])
        : await c.query(`INSERT INTO horse_assignments (occurrence_id, horse_id, rider_id, during) SELECT id, $2, $3, during FROM occurrences WHERE id = $1 RETURNING id`, [occ.id, b.horseId, b.riderId ?? null])
    ).rows[0];
    await writeAudit(c, user, occ.branchId, overridden ? AUDIT.HORSE_ASSIGN_OVERRIDE : AUDIT.HORSE_ASSIGN, ENTITY.ASSIGNMENT, ins.id, {
      occurrenceId: occ.id, horseId: b.horseId, riderId: b.riderId ?? null, ...(overridden ? { overridden: reasons.map((r) => r.code), reason: b.override!.reason } : {}),
    });
    return { id: ins.id as string, overridden, problems: overridden ? reasons : [] };
  }

  /**
   * Gives a session up to `wanted` more horses that are fit, free and suitable, the least worked that week first, so the
   * work is shared. A horse already working at this time is passed over. Every rule for assigning by hand applies, including the
   * rest the club asks between a horse's sessions. Runs inside the caller's transaction; returns how many were given.
   */
  async autoAssign(c: Tx, occurrenceId: string, wanted: number, user: AuthUser): Promise<number> {
    const now = Date.now();
    const { occ } = await this.openClass(c, occurrenceId, user, now);
    // Only horses that share a level with this arena, fit, and not already working at this time: the full rules are then checked one by one.
    const candidates = (
      await c.query(
        `SELECT h.id FROM horses h JOIN arenas ar ON ar.id = $3 AND h.levels && ar.supported_levels
          WHERE h.branch_id = $1 AND h.status = $2 AND ${rideTypeOk(6)}
            AND NOT EXISTS (SELECT 1 FROM horse_assignments a JOIN occurrences o ON o.id = a.occurrence_id
                             WHERE a.horse_id = h.id AND o.status <> 'cancelled'
                               AND a.during && tstzrange($4::timestamptz, $5::timestamptz))
          ORDER BY (SELECT count(*) FROM horse_assignments a WHERE a.horse_id = h.id AND a.during && tstzrange($4::timestamptz - interval '3 days', $4::timestamptz + interval '4 days')), h.name`,
        [occ.branchId, HORSE_STATUS.AVAILABLE, occ.arenaId, iso(occ.startsAt), iso(occ.endsAt), occ.rideTypeId],
      )
    ).rows as { id: string }[];
    let given = 0;
    for (const { id } of candidates) {
      if (given >= wanted) break;
      const horse = (await this.horseFor(c, id, true))!;
      // Nobody is booked yet, so the horse must suit the session's own level.
      if ((await this.reasonsFor(c, occ, horse, [occ.minLevel], now)).length) continue;
      const ins = (await c.query(`INSERT INTO horse_assignments (occurrence_id, horse_id, during) SELECT id, $2, during FROM occurrences WHERE id = $1 RETURNING id`, [occ.id, id])).rows[0];
      await writeAudit(c, user, occ.branchId, AUDIT.HORSE_ASSIGN, ENTITY.ASSIGNMENT, ins.id, { occurrenceId: occ.id, horseId: id, riderId: null, automatic: true });
      given += 1;
    }
    return given;
  }

  /**
   * For a ride in an open slot: puts aside a horse that suits this rider before the booking is made, or refuses it.
   * The caller books the rider in the same transaction and then calls releaseSpare.
   */
  async reserveFor(c: Tx, occurrenceId: string, riderId: string, user: AuthUser): Promise<void> {
    const needed = await c.query(
      `SELECT 1 FROM occurrences o WHERE o.id = $1 AND o.slot_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = o.id AND x.rider_id = $2)`,
      [occurrenceId, riderId],
    );
    if (!needed.rowCount) return;
    const full = await c.query(
      `SELECT 1 FROM occurrences o JOIN slots s ON s.id = o.slot_id WHERE o.id = $1 AND s.capacity <=
         (SELECT count(*) FROM bookings b JOIN occurrences x ON x.id = b.occurrence_id WHERE x.slot_id = s.id
           AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now())))`,
      [occurrenceId],
    );
    if (full.rowCount) throw new UnprocessableEntityException(problem('This slot is full.', 'SLOT_FULL'));
    // Horses are put aside one at a time until one suits this rider (level, weight and age).
    const actor = { ...user, role: ROLE.MANAGER };
    while (!(await c.query(`SELECT 1 FROM free_horses($1, $2) LIMIT 1`, [occurrenceId, riderId])).rowCount) {
      if (!(await this.autoAssign(c, occurrenceId, 1, actor))) {
        throw new UnprocessableEntityException(problem('No suitable horse is free at this time.', 'NO_HORSE_FREE'));
      }
    }
  }

  /** A slot that moved: its horses were put aside for the old time, so each booked rider is given one again. Call after the ride has moved. */
  async reassignFor(c: Tx, occurrenceId: string, riderIds: string[], user: AuthUser): Promise<void> {
    const actor = { ...user, role: ROLE.MANAGER };
    for (const riderId of riderIds) {
      let found: string | undefined;
      while (!(found = (await c.query(`SELECT assignment_id AS id FROM free_horses($1, $2) LIMIT 1`, [occurrenceId, riderId])).rows[0]?.id)) {
        if (!(await this.autoAssign(c, occurrenceId, 1, actor))) {
          throw new UnprocessableEntityException(problem('No suitable horse is free at that time.', 'NO_HORSE_FREE'));
        }
      }
      await c.query(`UPDATE horse_assignments SET rider_id = $2 WHERE id = $1`, [found, riderId]);
    }
    await this.releaseSpare(c, occurrenceId);
  }

  /** Horses put aside and not taken go back, for the other rides of that time. */
  async releaseSpare(c: Tx, occurrenceId: string): Promise<void> {
    await c.query(`DELETE FROM horse_assignments a USING occurrences o WHERE o.id = a.occurrence_id AND o.id = $1 AND o.slot_id IS NOT NULL AND a.rider_id IS NULL`, [occurrenceId]);
  }

  async unassign(rawId: string, rawAssignmentId: string, user: AuthUser) {
    const { assignmentId } = parse(AssignmentParams, { id: rawId, assignmentId: rawAssignmentId });
    const now = Date.now();
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const { occ, open } = await this.openClass(c, rawId, user, now);
      const a = (await c.query(`SELECT id, horse_id AS "horseId", rider_id AS "riderId" FROM horse_assignments WHERE id = $1 AND occurrence_id = $2 FOR UPDATE`, [assignmentId, occ.id])).rows[0];
      if (!a) throw new NotFoundException(problem('That assignment was not found.', HORSE_PROBLEM.ASSIGNMENT_NOT_FOUND));
      if (!open) throw new ConflictException(problem('This class is closed, so its horses can no longer be changed.', HORSE_PROBLEM.CLASS_CLOSED));
      await c.query(`DELETE FROM horse_assignments WHERE id = $1`, [assignmentId]);
      await writeAudit(c, user, occ.branchId, AUDIT.HORSE_UNASSIGN, ENTITY.ASSIGNMENT, assignmentId, { occurrenceId: occ.id, horseId: a.horseId, riderId: a.riderId });
      return { id: assignmentId, removed: true };
    });
  }

  /** Which horses could take this class (and for a given rider), and why the others cannot. Staff use it to pick. */
  async suggestions(rawId: string, query: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const q = parse(SuggestQuery, query);
    const now = Date.now();
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const { occ } = await this.openClass(c, id, user, now);
      let riderLevels: string[];
      if (q.riderId) {
        const r = (await c.query(`SELECT r.level FROM riders r WHERE r.id = $1 AND EXISTS (SELECT 1 FROM bookings bk WHERE bk.rider_id = r.id AND bk.occurrence_id = $2 AND bk.status = ANY($3::booking_status[]))`, [q.riderId, occ.id, LIVE])).rows[0];
        if (!r) throw new UnprocessableEntityException(problem('That rider is not booked into this class.', HORSE_PROBLEM.RIDER_NOT_IN_CLASS));
        riderLevels = [r.level];
      } else {
        riderLevels = (await c.query(`SELECT DISTINCT r.level FROM bookings bk JOIN riders r ON r.id = bk.rider_id WHERE bk.occurrence_id = $1 AND bk.status = ANY($2::booking_status[])`, [occ.id, LIVE])).rows.map((x) => x.level);
      }
      // Horses that suit this session's arena levels come first, fit ones before the rest, so a club with more horses than the list holds never loses a suitable one.
      const found = (await c.query(`SELECT h.id, h.name FROM horses h WHERE h.branch_id = $1 AND h.status <> ALL($2::horse_status[])
                                   ORDER BY h.levels && (SELECT supported_levels FROM arenas WHERE id = $4) DESC, ${rideTypeOk(5)} DESC, (h.status = 'available') DESC, h.name LIMIT $3`, [occ.branchId, HORSE_FINAL_STATUSES, LIMITS.horseSuggestionsMax + 1, occ.arenaId, occ.rideTypeId])).rows;
      const truncated = found.length > LIMITS.horseSuggestionsMax;
      const horses = found.slice(0, LIMITS.horseSuggestionsMax);
      const suitable: { id: string; name: string }[] = [];
      const unsuitable: { id: string; name: string; problems: Reason[] }[] = [];
      // For a named rider, a session horse that nobody is on yet may still be chosen.
      const on = new Set((await c.query(`SELECT horse_id AS id FROM horse_assignments WHERE occurrence_id = $1 AND ($2::boolean OR rider_id IS NOT NULL)`, [occ.id, !q.riderId])).rows.map((x) => x.id as string));
      for (const h of horses) {
        const horse = (await this.horseFor(c, h.id, false))!;
        const reasons = await this.reasonsFor(c, occ, horse, riderLevels, now, q.riderId);
        if (on.has(h.id)) reasons.unshift({ code: HORSE_PROBLEM.HORSE_BUSY, message: 'Already on this session.' });
        if (reasons.length === 0) suitable.push({ id: h.id, name: h.name });
        else unsuitable.push({ id: h.id, name: h.name, problems: reasons });
      }
      return { suitable, unsuitable, truncated };
    });
  }
}
