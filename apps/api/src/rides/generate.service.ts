import { BadRequestException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS } from '@trot/domain';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import type { Tx } from '../bookings/core.ts';
import { branchFor } from '../common/branch.ts';
import { pgErrorCode } from '../common/errors.ts';
import { parse } from '../common/validate.ts';
import { LIMITS, OCCURRENCE_STATUS, PG_ERROR, RIDE_FORMAT } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { AssignmentsService } from '../horses/assignments.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { ScheduleService } from '../schedule/schedule.service.ts';
import { RidesService } from './rides.service.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must look like 2026-12-31');
const KIND = { CLASS: 'class', RIDE: 'ride' } as const;

const Generate = z.object({
  branchId: uuid.optional(),
  arenaId: uuid,
  /** Used only when the arena has no coach of its own. */
  coachId: uuid.optional(),
  from: day,
  to: day,
  /** Which days of the week to fill, 0 for Sunday to 6 for Saturday. Left out means every day. */
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'choose at least one day').max(7).optional(),
  breakMinutes: z.number().int().min(0).max(LIMITS.generateMaxBreakMinutes),
  /** The types that take turns through each day. */
  types: z.array(z.object({ kind: z.enum([KIND.CLASS, KIND.RIDE]), typeId: uuid })).min(1).max(LIMITS.generateMaxTypes),
  /** Check only: report what would happen without saving anything. */
  dryRun: z.boolean().default(false),
});

const OneSession = z.object({
  branchId: uuid.optional(),
  arenaId: uuid,
  /** Used only when the arena has no coach of its own. */
  coachId: uuid.optional(),
  kind: z.enum([KIND.CLASS, KIND.RIDE]),
  typeId: uuid,
  startsAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time'),
});

interface Type { id: string; name: string; format: string; minLevel: string; minutes: number; capacity: number; priceMinor: number; arenaId: string | null; anyArena: boolean }
interface Outcome { created: { startsAt: string; title: string; places: number }[]; skipped: { startsAt: string; title: string; reason: string }[] }

interface Slot { arenaId: string; coachId: string; startsAt: string; capacity: number; type: Type }
const ends = (startsAt: string, minutesLong: number) => new Date(Date.parse(startsAt) + minutesLong * MS.minute).toISOString();

/** Thrown to undo a check-only run after everything has been worked out. */
class CheckedOnly { constructor(readonly outcome: Outcome) {} }
class Skip { constructor(readonly reason: string) {} }

const refuse = (message: string, field: string) => new BadRequestException({ message, problems: [{ field, message }] });
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const asClock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Fills an arena or route with sessions for a range of dates: each as long as its type says, with a break between, the chosen types taking
 * turns, inside the arena's opening hours. Every one goes through the same checks as a session made by hand, and gets fit,
 * free horses from those chosen for the arena; a horse never takes two sessions in a row. Horses are shared out one per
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

  /** One session at a customer's chosen time, made the same way as the automatic ones: the type's length, published, with a horse. */
  async one(body: unknown, user: AuthUser) {
    const b = parse(OneSession, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const arena = (
        await c.query(`SELECT name, max_capacity AS "maxCapacity", coach_id AS "coachId" FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL`, [b.arenaId, branchId])
      ).rows[0] as { name: string; maxCapacity: number; coachId: string | null } | undefined;
      if (!arena) throw new NotFoundException('Arena not found.');
      const coachId = arena.coachId ?? b.coachId;
      if (!coachId) throw refuse(`${arena.name} has no coach of its own, so choose one.`, 'coachId');
      const type = (await this.types(c, branchId, { arenaId: b.arenaId, types: [{ kind: b.kind, typeId: b.typeId }] })).get(b.typeId)!;
      const s = { arenaId: b.arenaId, coachId, startsAt: new Date(b.startsAt).toISOString(), capacity: Math.min(type.capacity, arena.maxCapacity), type };
      const id = b.kind === KIND.RIDE ? await this.ride(c, branchId, s, user) : await this.session(c, branchId, s, user);
      const horses = await this.horses.autoAssign(c, id, 1, user, LIMITS.generateBreakMinutes + 1);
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
        `SELECT name, max_capacity AS "maxCapacity", coach_id AS "coachId", to_char(opens_at, 'HH24:MI') AS "opensAt", to_char(closes_at, 'HH24:MI') AS "closesAt"
           FROM arenas WHERE id = $1 AND branch_id = $2 AND removed_at IS NULL`,
        [b.arenaId, branchId],
      )
    ).rows[0] as { name: string; maxCapacity: number; coachId: string | null; opensAt: string | null; closesAt: string | null } | undefined;
    if (!arena) throw new NotFoundException('Arena not found.');
    if (!arena.opensAt || !arena.closesAt) throw new UnprocessableEntityException(`Set the opening and closing times of ${arena.name} first, under Administration.`);
    const coachId = arena.coachId ?? b.coachId;
    if (!coachId) throw refuse(`${arena.name} has no coach of its own, so choose one.`, 'coachId');

    const types = await this.types(c, branchId, b);

    // Every slot of every day, on the branch's own clock. The types take turns, carrying on from one day to the next.
    const plan: { day: string; at: string; kind: string; type: Type }[] = [];
    for (const d of days) {
      // The day stops when the next type in turn would run past closing time.
      for (let m = minutes(arena.opensAt); ;) {
        const turn = b.types[plan.length % b.types.length]!;
        const type = types.get(turn.typeId)!;
        if (m + type.minutes > minutes(arena.closesAt) || plan.length > LIMITS.generateMaxSessions) break;
        plan.push({ day: d, at: asClock(m), kind: turn.kind, type });
        m += type.minutes + b.breakMinutes;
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
        const s = { arenaId: b.arenaId, coachId, startsAt, capacity, type: p.type };
        const id = p.kind === KIND.RIDE ? await this.ride(c, branchId, s, user) : await this.session(c, branchId, s, user);
        if (!(await this.horses.autoAssign(c, id, 1, user, b.breakMinutes + 1))) throw new Skip('No horse of this arena is free and suitable.');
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
        if (!(await this.horses.autoAssign(c, m.id, 1, user, b.breakMinutes + 1))) continue;
        m.outcome.places += 1;
        if (m.outcome.places < m.capacity) again.push(m);
      }
      waiting = again;
    }
    return out;
  }

  private async types(c: Tx, branchId: string, b: Pick<z.infer<typeof Generate>, 'arenaId' | 'types'>) {
    const ids = (kind: string) => b.types.filter((x) => x.kind === kind).map((x) => x.typeId);
    const rows = (
      await c.query(
        `SELECT id, name, format::text AS format, min_level::text AS "minLevel", duration_minutes AS minutes, capacity, price_minor AS "priceMinor", NULL::uuid AS "arenaId", false AS "anyArena"
           FROM class_types WHERE branch_id = $1 AND active AND id = ANY($2::uuid[])
         UNION ALL
         SELECT id, name, $4, min_level::text, duration_minutes, capacity, price_minor, arena_id, any_arena FROM ride_types WHERE branch_id = $1 AND active AND id = ANY($3::uuid[])`,
        [branchId, ids(KIND.CLASS), ids(KIND.RIDE), RIDE_FORMAT],
      )
    ).rows as Type[];
    const found = new Map(rows.map((t) => [t.id, t]));
    for (const chosen of b.types) {
      const t = found.get(chosen.typeId);
      if (!t) throw refuse('One of the chosen types is not available in this branch.', 'types');
      if (!t.anyArena && t.arenaId && t.arenaId !== b.arenaId) throw refuse(`${t.name} has a different usual place.`, 'types');
    }
    return found;
  }

  /** A class, saved as a draft until it has a horse. */
  private async session(c: Tx, branchId: string, s: Slot, user: AuthUser): Promise<string> {
    const made = await this.schedules.place(c, branchId, {
      branchId, title: s.type.name, arenaId: s.arenaId, coachId: s.coachId, format: s.type.format, minLevel: s.type.minLevel, status: OCCURRENCE_STATUS.DRAFT,
      startsAt: s.startsAt, endsAt: ends(s.startsAt, s.type.minutes), capacity: s.capacity, priceMinor: s.type.priceMinor, classTypeId: s.type.id,
    }, user, undefined);
    return made.id!;
  }

  /** A ride, saved as a draft until it has a horse. It takes its rules and length from the ride type (and its dated rates). */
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
