import { BadRequestException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS } from '@saddlio/domain';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import type { Tx } from '../bookings/core.ts';
import { branchFor } from '../common/branch.ts';
import { pgErrorCode } from '../common/errors.ts';
import { slotsSql } from '../common/hours.ts';
import type { Slot as OpenSlot } from '../common/hours.ts';
import { parse } from '../common/validate.ts';
import { LIMITS, OCCURRENCE_STATUS, PG_ERROR, RIDE_FORMAT } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { AssignmentsService } from '../horses/assignments.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { ScheduleService } from '../schedule/schedule.service.ts';
import { RidesService } from './rides.service.ts';
import { isoTime } from '../common/schemas.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must look like 2026-12-31');
const Generate = z.object({
  branchId: uuid.optional(),
  arenaId: uuid,
  /** The coaches who take turns leading the rides. Used only when the arena has no coaches of its own. */
  coachIds: z.array(uuid).max(LIMITS.arenaCoachesMax).optional(),
  from: day,
  to: day,
  /** Which days of the week to fill, 0 for Sunday to 6 for Saturday. Left out means every day. */
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'choose at least one day').max(7).optional(),
  /** The ride types that take turns through each day. Only rides are made automatically. */
  rideTypeIds: z.array(uuid).min(1, 'choose at least one ride type').max(LIMITS.generateMaxTypes),
  /** Check only: report what would happen without saving anything. */
  dryRun: z.boolean().default(false),
});

const OneSession = z.object({
  branchId: uuid.optional(),
  arenaId: uuid,
  /** Used only when the arena has no coach of its own. */
  coachId: uuid.optional(),
  rideTypeId: uuid,
  startsAt: isoTime,
});

/** A ride as it will be made, from its ride type. */
interface Type { id: string; name: string; format: string; minLevel: string; minutes: number; capacity: number; priceMinor: number; arenaId: string | null; anyArena: boolean }
interface Outcome { created: { startsAt: string; title: string; places: number }[]; skipped: { startsAt: string; title: string; reason: string }[] }

interface Slot { arenaId: string; coachId: string; startsAt: string; capacity: number; type: Type }
/** True when a refusal is only about the coach, so another coach may do. */
const onlyCoachProblems = (e: unknown): boolean => {
  if (!(e instanceof UnprocessableEntityException)) return false;
  const problems = (e.getResponse() as { problems?: { code?: string }[] }).problems ?? [];
  return problems.length > 0 && problems.every((p) => (p.code ?? '').startsWith('COACH_'));
};

/** Thrown to undo a check-only run after everything has been worked out. */
class CheckedOnly { constructor(readonly outcome: Outcome) {} }
class Skip { constructor(readonly reason: string) {} }

const refuse = (message: string, field: string) => new BadRequestException({ message, problems: [{ field, message }] });
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const asClock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Fills an arena or route with rides for a range of dates: each as long as its ride type says, one after the other, the chosen ride types taking
 * turns, inside the arena's opening hours. Every one goes through the same checks as a session made by hand, and gets fit,
 * free horses of the arena, so a horse is not given two sessions closer than the club's rest between a horse's sessions. Horses are shared out one per
 * session first, then again while any are free. A session with no horse is not created.
 */
@Injectable()
export class GenerateService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(ScheduleService) private readonly schedules: ScheduleService,
    @Inject(RidesService) private readonly rides: RidesService,
    @Inject(AssignmentsService) private readonly horses: AssignmentsService,
  ) {}

  async generate(body: unknown, user: AuthUser) {
    const b = parse(Generate, body);
    const branchId = branchFor(b.branchId, user);
    const days: string[] = [];
    for (let t = Date.parse(`${b.from}T00:00:00Z`); t <= Date.parse(`${b.to}T00:00:00Z`) && days.length <= LIMITS.generateMaxDays; t += MS.day) days.push(new Date(t).toISOString().slice(0, 10));
    if (!days.length) throw refuse('The last date must not be before the first.', 'to');
    if (days.length > LIMITS.generateMaxDays) throw refuse(`Choose at most ${LIMITS.generateMaxDays} days at a time.`, 'to');

    const chosen = days.filter((d) => !b.weekdays || b.weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
    if (!chosen.length) throw refuse('None of the chosen days of the week falls inside these dates.', 'weekdays');

    try {
      const outcome = await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
        const out = await this.fill(c, branchId, b, chosen, user);
        if (b.dryRun) throw new CheckedOnly(out);
        return out;
      });
      return { dryRun: false, ...outcome };
    } catch (e: unknown) {
      if (e instanceof CheckedOnly) return { dryRun: true, ...e.outcome };
      throw e;
    }
  }

  /** One ride at a customer's chosen time, made the same way as the automatic ones: its ride type's length, published, with a horse. */
  async one(body: unknown, user: AuthUser) {
    const b = parse(OneSession, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const arena = (
        await c.query(`SELECT name, max_capacity AS "maxCapacity", ARRAY(SELECT ac.coach_id FROM arena_coaches ac WHERE ac.arena_id = arenas.id ORDER BY ac.coach_id) AS "coachIds" FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL AND active`, [b.arenaId, branchId])
      ).rows[0] as { name: string; maxCapacity: number; coachIds: string[] } | undefined;
      if (!arena) throw new NotFoundException('Arena not found.');
      const pool = arena.coachIds.length ? arena.coachIds : b.coachId ? [b.coachId] : [];
      if (!pool.length) throw refuse(`${arena.name} has no coach of its own, so choose one.`, 'coachId');
      const [type] = await this.resolve(c, branchId, b.arenaId, arena, [b.rideTypeId]);
      const s = { arenaId: b.arenaId, startsAt: new Date(b.startsAt).toISOString(), capacity: Math.min(type!.capacity, arena.maxCapacity), type: type! };
      const id = await this.rideWithCoach(c, branchId, pool, 0, s, user);
      const horses = await this.horses.autoAssign(c, id, 1, user);
      if (!horses) {
        const message = 'No horse of this arena is free and suitable at this time.';
        throw new UnprocessableEntityException({ message, problems: [{ code: 'NO_HORSE_FREE', message }] });
      }
      await c.query(`UPDATE occurrences SET status = $2, horse_required = true WHERE id = $1`, [id, OCCURRENCE_STATUS.PUBLISHED]);
      return { id, places: horses };
    });
  }

  private async fill(c: Tx, branchId: string, b: z.infer<typeof Generate>, days: string[], user: AuthUser): Promise<Outcome> {
    const arena = (
      await c.query(
        `SELECT name, max_capacity AS "maxCapacity", ARRAY(SELECT ac.coach_id FROM arena_coaches ac WHERE ac.arena_id = arenas.id ORDER BY ac.coach_id) AS "coachIds", ${slotsSql('arenas.id')} AS hours
           FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL AND active`,
        [b.arenaId, branchId],
      )
    ).rows[0] as { name: string; maxCapacity: number; coachIds: string[]; hours: OpenSlot[] } | undefined;
    if (!arena) throw new NotFoundException('Arena not found.');
    if (!arena.hours.length) throw new UnprocessableEntityException(`Set the opening hours of ${arena.name} first, under Administration.`);
    const pool = arena.coachIds.length ? arena.coachIds : (b.coachIds ?? []);
    if (!pool.length) throw refuse(`${arena.name} has no coach of its own, so choose one.`, 'coachIds');

    const types = await this.resolve(c, branchId, b.arenaId, arena, b.rideTypeIds);

    // Every slot of every day, on the branch's own clock. The sessions take turns, carrying on from one day to the next.
    const plan: { day: string; at: string; type: Type }[] = [];
    for (const d of days) {
      // Each opening slot of the day is filled in turn; a slot stops when the next session in turn would run past its closing time.
      for (const slot of arena.hours) for (let m = minutes(slot.from); ;) {
        const type = types[plan.length % types.length]!;
        if (m + type.minutes > minutes(slot.to) || plan.length > LIMITS.generateMaxSessions) break;
        plan.push({ day: d, at: asClock(m), type });
        m += type.minutes;
      }
      if (plan.length > LIMITS.generateMaxSessions) throw refuse(`That is more than ${LIMITS.generateMaxSessions} sessions. Choose fewer days.`, 'to');
    }
    if (!plan.length) throw refuse('No session fits inside the opening hours.', 'arenaId');
    const starts = (
      await c.query(
        `SELECT (p.day::date + p.at::time) AT TIME ZONE b.time_zone AS s FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS p(day, at, n), branches b WHERE b.id = $3 ORDER BY p.n`,
        [plan.map((p) => p.day), plan.map((p) => p.at), branchId],
      )
    ).rows.map((r) => (r.s as Date).getTime());

    // First every session gets one horse; a session that cannot get one is not created.
    const out: Outcome = { created: [], skipped: [] };
    const made: { id: string; capacity: number; outcome: Outcome['created'][number] }[] = [];
    for (const [i, p] of plan.entries()) {
      const startsAt = new Date(starts[i]!).toISOString();
      const capacity = Math.min(p.type.capacity, arena.maxCapacity);
      // A savepoint per session: one that cannot be scheduled must not spoil the others.
      await c.query('SAVEPOINT generated');
      try {
        const s = { arenaId: b.arenaId, startsAt, capacity, type: p.type };
        const id = await this.rideWithCoach(c, branchId, pool, i, s, user);
        if (!(await this.horses.autoAssign(c, id, 1, user))) throw new Skip('No horse of this arena is free and suitable.');
        // Places follow the horses, so no rider is booked without one.
        await c.query(`UPDATE occurrences SET status = $2, horse_required = true WHERE id = $1`, [id, OCCURRENCE_STATUS.PUBLISHED]);
        await c.query('RELEASE SAVEPOINT generated');
        const outcome = { startsAt, title: p.type.name, places: 1 };
        out.created.push(outcome);
        made.push({ id, capacity, outcome });
      } catch (e: unknown) {
        await c.query('ROLLBACK TO SAVEPOINT generated');
        out.skipped.push({ startsAt, title: p.type.name, reason: this.why(e) });
      }
    }
    // Then the horses still free are shared out, one more per session at a time, up to the places of each.
    let waiting = made.filter((m) => m.capacity > 1);
    while (waiting.length) {
      const again: typeof made = [];
      for (const m of waiting) {
        if (!(await this.horses.autoAssign(c, m.id, 1, user))) continue;
        m.outcome.places += 1;
        if (m.outcome.places < m.capacity) again.push(m);
      }
      waiting = again;
    }
    return out;
  }

  /** What each chosen ride will be, in the same order, from its ride type. */
  private async resolve(c: Tx, branchId: string, arenaId: string, arena: { maxCapacity: number }, ids: string[]): Promise<Type[]> {
    const rows = (
      await c.query(
        `SELECT id, name, $3 AS format, min_level::text AS "minLevel", duration_minutes AS minutes, price_minor AS "priceMinor", arena_id AS "arenaId", any_arena AS "anyArena"
           FROM ride_types WHERE branch_id = $1 AND active AND id = ANY($2::uuid[])`,
        [branchId, ids, RIDE_FORMAT],
      )
    ).rows as Omit<Type, 'capacity'>[];
    const found = new Map(rows.map((t) => [t.id, t]));
    return ids.map((id) => {
      const t = found.get(id);
      if (!t) throw refuse('One of the chosen ride types is not available in this branch.', 'rideTypeIds');
      if (!t.anyArena && t.arenaId && t.arenaId !== arenaId) throw refuse(`${t.name} has a different usual place.`, 'rideTypeIds');
      // A ride has as many places as its arena holds; each is given a horse, so a ride opens with as many as it has horses.
      return { ...t, capacity: arena.maxCapacity };
    });
  }

  /**
   * A ride with one of the coaches, the next in turn first. A coach who is busy, away or not allowed at that time is passed over for the
   * next one; if none can lead it, the first coach's refusal is the reason.
   */
  private async rideWithCoach(c: Tx, branchId: string, pool: string[], turn: number, s: Omit<Slot, 'coachId'>, user: AuthUser): Promise<string> {
    let first: unknown;
    for (let k = 0; k < pool.length; k++) {
      const coachId = pool[(turn + k) % pool.length]!;
      await c.query('SAVEPOINT coach_try');
      try {
        const id = await this.ride(c, branchId, { ...s, coachId }, user);
        await c.query('RELEASE SAVEPOINT coach_try');
        return id;
      } catch (e: unknown) {
        await c.query('ROLLBACK TO SAVEPOINT coach_try');
        await c.query('RELEASE SAVEPOINT coach_try');
        first ??= e;
        if (!onlyCoachProblems(e) || k === pool.length - 1) throw first;
      }
    }
    throw first;
  }

  /** A ride, saved as a draft until it has a horse. It takes its rules and length from the ride type. */
  private async ride(c: Tx, branchId: string, s: Slot, user: AuthUser): Promise<string> {
    const fill = this.rides.fromType({ rideTypeId: s.type.id, startsAt: s.startsAt, capacity: s.capacity, status: OCCURRENCE_STATUS.DRAFT });
    const made = await this.schedules.place(c, branchId, {
      branchId, title: '', arenaId: s.arenaId, coachId: s.coachId, format: RIDE_FORMAT, minLevel: s.type.minLevel, status: OCCURRENCE_STATUS.DRAFT,
      startsAt: s.startsAt, endsAt: s.startsAt, capacity: 1, priceMinor: 0,
    }, user, undefined, fill);
    return made.id!;
  }

  /** Why one session was left out. Anything unexpected stops the whole run, so nothing is half done. */
  private why(e: unknown): string {
    if (e instanceof Skip) return e.reason;
    if (e instanceof UnprocessableEntityException) {
      const r = e.getResponse() as { message?: string; problems?: { message?: string }[] };
      return r.problems?.map((p) => p.message).filter(Boolean).join(' ') || r.message || 'Cannot be scheduled.';
    }
    if (([PG_ERROR.EXCLUSION_VIOLATION, PG_ERROR.DEADLOCK_DETECTED] as string[]).includes(pgErrorCode(e) ?? '')) return 'Someone else just took this time.';
    throw e;
  }
}
