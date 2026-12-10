import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import type { Tx } from '../bookings/core.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { epochMs } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { ACCOUNT_STATUS, ADMIN_PROBLEM, AUDIT, ENTITY, LIMITS, OCCURRENCE_STATUS, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { cancelRides, matters, ridesInTheWay } from './cancel-rides.ts';
import { ClosureParams, CreateArena, CreateClosure, IdParam, ListArenas, UpdateArena } from './branches.schemas.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
const iso = (ms: number) => new Date(ms).toISOString();
const COLS = `a.id, a.active, a.name, a.max_capacity AS "maxCapacity", a.supported_levels::text[] AS "supportedLevels", a.kind, a.surface, a.activities, a.length_m::float AS "lengthM", a.width_m::float AS "widthM", a.shared_use AS "sharedUse",
  a.auto_months AS "autoMonths", a.slot_minutes AS "slotMinutes", a.slot_weekdays AS "slotWeekdays",
  coalesce((SELECT json_agg(json_build_object('from', to_char(h.opens_at, 'HH24:MI'), 'to', to_char(h.closes_at, 'HH24:MI')) ORDER BY h.opens_at) FROM arena_hours h WHERE h.arena_id = a.id), '[]'::json) AS hours,
  coalesce((SELECT json_agg(json_build_object('id', s.id, 'name', s.full_name) ORDER BY s.full_name) FROM arena_coaches ac JOIN accounts s ON s.id = ac.coach_id WHERE ac.arena_id = a.id), '[]'::json) AS coaches`;
const DETAILS: Record<string, string> = { kind: 'kind', surface: 'surface', activities: 'activities', lengthM: 'length_m', widthM: 'width_m', sharedUse: 'shared_use', active: 'active' };

@Injectable()
export class ArenasService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  private async nameTaken(c: Tx, branchId: string, name: string, exceptId?: string) {
    return ((await c.query(`SELECT 1 FROM arenas WHERE removed_at IS NULL AND branch_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`, [branchId, name, exceptId ?? null])).rowCount ?? 0) > 0;
  }
  /** Live classes in this arena that overlap a time range. */
  private async classesIn(c: Tx, arenaId: string, from: string, to: string) {
    return (
      await c.query(
        `SELECT id, title, ${epochMs('lower(during)')} AS "startsAt" FROM occurrences
          WHERE arena_id = $1 AND status <> $2 AND during && tstzrange($3::timestamptz, $4::timestamptz) ORDER BY lower(during) LIMIT $5`,
        [arenaId, OCCURRENCE_STATUS.CANCELLED, from, to, LIMITS.affectedClassesShown],
      )
    ).rows.map((r) => ({ id: r.id, title: r.title, startsAt: Number(r.startsAt) }));
  }

  private async saveDetails(c: Tx, id: string, b: Record<string, unknown>) {
    const keys = Object.keys(DETAILS).filter((k) => b[k] !== undefined);
    if (!keys.length) return;
    await c.query(`UPDATE arenas SET ${keys.map((k, i) => `${DETAILS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => b[k])]);
  }

  /** Replaces the coaches of the arena. Each must be an active coach of the arena's own branch. Empty means any coach. */
  private async saveCoaches(c: Tx, arenaId: string, coachIds: string[]) {
    if (coachIds.length) {
      const found = (
        await c.query(
          `SELECT count(DISTINCT s.id)::int AS n FROM accounts s JOIN account_branches ab ON ab.account_id = s.id JOIN arenas a ON a.branch_id = ab.branch_id
            WHERE a.id = $1 AND s.id = ANY($2::uuid[]) AND s.role = $3 AND s.status = $4`,
          [arenaId, coachIds, ROLE.COACH, ACCOUNT_STATUS.ACTIVE],
        )
      ).rows[0].n as number;
      if (found !== coachIds.length) throw new BadRequestException({ message: 'Choose coaches who work in this branch.', problems: [{ field: 'coachIds', message: 'must all be coaches of this branch' }] });
    }
    await c.query(`DELETE FROM arena_coaches WHERE arena_id = $1 AND NOT (coach_id = ANY($2::uuid[]))`, [arenaId, coachIds]);
    await c.query(`INSERT INTO arena_coaches (arena_id, coach_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [arenaId, coachIds]);
  }

  /** Replaces the parts of the day the arena is open. Empty means no limit. The schema has already checked the slots. */
  private async saveHours(c: Tx, arenaId: string, slots: { from: string; to: string }[]) {
    await c.query(`DELETE FROM arena_hours WHERE arena_id = $1`, [arenaId]);
    for (const x of slots) await c.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,$2::time,$3::time)`, [arenaId, x.from, x.to]);
  }

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListArenas, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => ({
      arenas: (await c.query(`SELECT ${COLS} FROM arenas a WHERE a.branch_id = $1 AND a.removed_at IS NULL AND NOT a.off_site ORDER BY a.name`, [branchId])).rows,
    }));
  }

  async create(body: unknown, user: AuthUser) {
    const b = parse(CreateArena, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      if (await this.nameTaken(c, branchId, b.name)) throw new ConflictException(problem('An arena with that name already exists in this branch.', ADMIN_PROBLEM.NAME_TAKEN));
      const id: string = (await c.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,$3) RETURNING id`, [branchId, b.name, b.maxCapacity])).rows[0].id;
      await this.saveDetails(c, id, b);
      if (b.coachIds !== undefined) await this.saveCoaches(c, id, b.coachIds);
      if (b.supportedLevels) await c.query(`UPDATE arenas SET supported_levels = $2::level[] WHERE id = $1`, [id, b.supportedLevels]);
      if (b.hours) await this.saveHours(c, id, b.hours);
      await writeAudit(c, user, branchId, AUDIT.ARENA_CREATE, ENTITY.ARENA, id, { name: b.name, maxCapacity: b.maxCapacity });
      return { id };
    });
  }

  async update(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(UpdateArena, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const a = (await c.query(`SELECT id, branch_id AS "branchId", name, max_capacity AS "maxCapacity" FROM arenas WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
      if (b.name !== undefined && (await this.nameTaken(c, a.branchId, b.name, id))) throw new ConflictException(problem('An arena with that name already exists in this branch.', ADMIN_PROBLEM.NAME_TAKEN));
      if (b.maxCapacity !== undefined && b.maxCapacity < a.maxCapacity) {
        const over = await c.query(`SELECT id, title FROM occurrences WHERE arena_id = $1 AND status <> $2 AND upper(during) > now() AND capacity > $3 LIMIT $4`, [id, OCCURRENCE_STATUS.CANCELLED, b.maxCapacity, LIMITS.affectedClassesShown]);
        if (over.rowCount) throw new ConflictException({ ...problem('Classes ahead have more places than that. Change those classes first.', ADMIN_PROBLEM.ARENA_HAS_CLASSES), classes: over.rows });
      }
      // A level cannot be taken away while a session of that level is still planned here.
      if (b.supportedLevels !== undefined) {
        const other = await c.query(
          `SELECT id, title FROM occurrences WHERE arena_id = $1 AND status <> $2 AND upper(during) > now() AND NOT (min_level = ANY($3::level[])) ORDER BY lower(during) LIMIT $4`,
          [id, OCCURRENCE_STATUS.CANCELLED, b.supportedLevels, LIMITS.affectedClassesShown],
        );
        if (other.rowCount) throw new ConflictException({ ...problem(`Sessions ahead in this arena are for another level (${[...new Set(other.rows.map((r) => r.title))].join(', ')}). Move or cancel them first.`, ADMIN_PROBLEM.ARENA_HAS_CLASSES), classes: other.rows });
      }
      await c.query(`UPDATE arenas SET name = coalesce($2, name), max_capacity = coalesce($3, max_capacity), supported_levels = coalesce($4::level[], supported_levels) WHERE id = $1`, [id, b.name ?? null, b.maxCapacity ?? null, b.supportedLevels ?? null]);
      await this.saveDetails(c, id, b);
      if (b.coachIds !== undefined) await this.saveCoaches(c, id, b.coachIds);
      if (b.hours) await this.saveHours(c, id, b.hours);
      await writeAudit(c, user, a.branchId, AUDIT.ARENA_UPDATE, ENTITY.ARENA, id, { from: { name: a.name, maxCapacity: a.maxCapacity }, to: { name: b.name ?? a.name, maxCapacity: b.maxCapacity ?? a.maxCapacity } });
      return (await c.query(`SELECT ${COLS} FROM arenas a WHERE a.id = $1`, [id])).rows[0];
    });
  }

  /** Takes an arena out of use for good. Refused while anything ahead still needs it; the past keeps its name. */
  async remove(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const a = (await c.query(`SELECT branch_id AS "branchId", name FROM arenas WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
      const ahead = (await c.query(`SELECT count(*)::int AS n FROM occurrences WHERE arena_id = $1 AND status <> $2 AND upper(during) > now()`, [id, OCCURRENCE_STATUS.CANCELLED])).rows[0].n as number;
      if (ahead) throw new ConflictException(problem(`${a.name} still has ${ahead} upcoming session(s). Move or cancel them first, from the calendar.`, ADMIN_PROBLEM.ARENA_HAS_CLASSES));
      const rides = (await c.query(`SELECT name FROM ride_types WHERE arena_id = $1 AND active ORDER BY name`, [id])).rows.map((r) => r.name as string);
      if (rides.length) throw new ConflictException(problem(`${a.name} is the usual place for ${rides.join(', ')}. Change those ride types first, under Finance.`, ADMIN_PROBLEM.ARENA_HAS_CLASSES));
      await c.query(`UPDATE arenas SET removed_at = now() WHERE id = $1`, [id]);
      await writeAudit(c, user, a.branchId, AUDIT.ARENA_REMOVE, ENTITY.ARENA, id, { name: a.name });
      return { id, removed: true };
    });
  }

  async listClosures(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      if (!(await c.query(`SELECT 1 FROM arenas WHERE id = $1 AND removed_at IS NULL`, [id])).rowCount) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
      const rows = (await c.query(`SELECT id, ${epochMs('lower(during)')} AS "from", ${epochMs('upper(during)')} AS "to", reason FROM arena_closures WHERE arena_id = $1 AND upper(during) > now() ORDER BY lower(during)`, [id])).rows;
      return { closures: rows.map((r) => ({ ...r, from: Number(r.from), to: Number(r.to) })) };
    });
  }

  private closureTimes(body: unknown) {
    const b = parse(CreateClosure, body);
    const from = Date.parse(b.from);
    const to = Date.parse(b.to);
    if (to <= from) throw new BadRequestException({ message: 'The end must be after the start.', problems: [{ field: 'to', message: 'must be after from' }] });
    if (to - from > LIMITS.closureMaxDays * MS.day) throw new BadRequestException({ message: `A closure may be at most ${LIMITS.closureMaxDays} days.`, problems: [{ field: 'to', message: 'range too long' }] });
    if (to <= Date.now()) throw new UnprocessableEntityException(problem('That closure is already over.', ADMIN_PROBLEM.CLOSURE_IN_PAST));
    return { b, from, to };
  }

  /** What saving this closure would cancel, asked before saving so the manager can decide. Changes nothing. */
  async previewClosure(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { from, to } = this.closureTimes(body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      if (!(await c.query(`SELECT 1 FROM arenas WHERE id = $1 AND removed_at IS NULL`, [id])).rowCount) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
      const all = await ridesInTheWay(c, [id], iso(from), iso(to));
      return { total: all.length, rides: all.filter(matters) };
    });
  }

  /**
   * Closes an arena for a time. Rides planned then refuse it, so nobody turns up to a closed arena, unless the manager asks for them
   * to be cancelled: then the closure and every cancellation are saved together, and the riders and coaches are told.
   */
  async createClosure(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { b, from, to } = this.closureTimes(body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const a = (await c.query(`SELECT id, name, branch_id AS "branchId" FROM arenas WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
      const classes = await this.classesIn(c, id, iso(from), iso(to));
      if (classes.length && !b.cancelRides) throw new ConflictException({ ...problem('There are classes in that arena during this time. Move or cancel them first.', ADMIN_PROBLEM.ARENA_HAS_CLASSES), classes });
      const closureId: string = (await c.query(`INSERT INTO arena_closures (arena_id, during, reason) VALUES ($1, tstzrange($2::timestamptz,$3::timestamptz), $4) RETURNING id`, [id, iso(from), iso(to), b.reason])).rows[0].id;
      const rides = b.cancelRides ? await ridesInTheWay(c, [id], iso(from), iso(to)) : [];
      const told = await cancelRides(c, rides, { branchId: a.branchId, reason: b.reason, key: `closure:${closureId}` }, user);
      await writeAudit(c, user, a.branchId, AUDIT.CLOSURE_CREATE, ENTITY.ARENA_CLOSURE, closureId, { arenaId: id, from: iso(from), to: iso(to), reason: b.reason, ridesCancelled: told });
      return { id: closureId, ridesCancelled: told };
    });
  }

  async deleteClosure(rawId: string, rawClosureId: string, user: AuthUser) {
    const { id, closureId } = parse(ClosureParams, { id: rawId, closureId: rawClosureId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const a = (await c.query(`SELECT branch_id AS "branchId" FROM arenas WHERE id = $1`, [id])).rows[0];
      const gone = a ? await c.query(`DELETE FROM arena_closures WHERE id = $1 AND arena_id = $2 RETURNING id`, [closureId, id]) : undefined;
      if (!a || !gone?.rowCount) throw new NotFoundException(problem('Closure not found.', ADMIN_PROBLEM.CLOSURE_NOT_FOUND));
      await writeAudit(c, user, a.branchId, AUDIT.CLOSURE_DELETE, ENTITY.ARENA_CLOSURE, closureId, { arenaId: id });
      return { id: closureId, removed: true };
    });
  }
}
