import { applyHorseLevels } from './horse-levels.service.ts';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { MS } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { epochMs } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, ENTITY, HORSE_FINAL_STATUSES, HORSE_PROBLEM, HORSE_STATUS, LIMITS, OCCURRENCE_STATUS, PG_ERROR, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import type { Tx } from '../bookings/core.ts';
import { AddCare, askedLevels, CreateHorse, IdParam, ListHorses, SetHorseStatus, UpdateHorse, WorkloadQuery } from './horses.schemas.ts';
import { pgErrorCode } from '../common/errors.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
/** The refusal for a horse that can never work again. Its code says which of the final statuses it is in. */
const finalHorse = (status: string, verb: 'edited' | 'changed') =>
  status === HORSE_STATUS.DECEASED ? problem(`A horse that has died cannot be ${verb}.`, HORSE_PROBLEM.HORSE_DECEASED) : problem(`A retired horse cannot be ${verb}.`, HORSE_PROBLEM.HORSE_RETIRED);
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
/** Request field -> column for the profile details. Only these names ever reach the SQL. */
const PROFILE: Record<string, string> = { owner: 'owner', stable: 'stable', stall: 'stall', maxRiderWeightKg: 'max_rider_weight_kg', minRiderAge: 'min_rider_age', maxSessionsPerDay: 'max_sessions_per_day', maxSessionsPerWeek: 'max_sessions_per_week', minRestMinutes: 'min_rest_minutes', formats: 'formats' };
const HORSE_COLS = `h.id, h.name, h.status, h.suitable_levels::text[] AS "suitableLevels", h.notes, h.owner, h.stable, h.stall,
  h.max_rider_weight_kg AS "maxRiderWeightKg", h.min_rider_age AS "minRiderAge", h.max_sessions_per_day AS "maxSessionsPerDay", h.max_sessions_per_week AS "maxSessionsPerWeek", h.min_rest_minutes AS "minRestMinutes", h.formats::text[] AS formats,
  (SELECT to_char(min(due_on), 'YYYY-MM-DD') FROM (SELECT DISTINCT ON (kind) kind, due_on FROM horse_care_events e WHERE e.horse_id = h.id ORDER BY kind, happened_on DESC, recorded_at DESC) x) AS "nextCareDue",
  h.levels::text[] AS levels, h.own_limits AS "ownLimits",
  (SELECT coalesce(json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY lower(t.name)), '[]'::json) FROM horse_ride_types hr JOIN ride_types t ON t.id = hr.ride_type_id WHERE hr.horse_id = h.id) AS "rideTypes"`;
const iso = (ms: number) => new Date(ms).toISOString();

/** The limits a single horse may have different from its level's. */
const OWN_LIMITS = ['maxRiderWeightKg', 'minRiderAge', 'maxSessionsPerDay', 'maxSessionsPerWeek', 'minRestMinutes'] as const;

@Injectable()
export class HorsesService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListHorses, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const where = `h.branch_id = $1 AND ($2::horse_status[] IS NULL OR h.status = ANY($2::horse_status[])) AND ($3::text IS NULL OR unaccent(h.name) ILIKE unaccent($3) ESCAPE '\\')`;
      const args = [branchId, q.status ?? null, q.q ? likePattern(q.q) : null];
      const total = Number((await c.query(`SELECT count(*) AS n FROM horses h WHERE ${where}`, args)).rows[0].n);
      // How many sessions each horse has today, on the branch's own clock.
      const today = `(SELECT count(DISTINCT ha.occurrence_id)::int FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id
                       WHERE ha.horse_id = h.id AND o.status <> 'cancelled'
                         AND (lower(ha.during) AT TIME ZONE (SELECT time_zone FROM branches WHERE id = h.branch_id))::date = (now() AT TIME ZONE (SELECT time_zone FROM branches WHERE id = h.branch_id))::date)`;
      // How many rides still to come the horse is on, as the Replace screen lists them (a coach sees their own): with none, there is nothing to replace.
      const ahead = `(SELECT count(*)::int FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id
                       WHERE ha.horse_id = h.id AND upper(o.during) > now() AND o.status IN ('draft', 'published', 'in_progress') AND ($6::uuid IS NULL OR o.coach_id = $6))`;
      const horses = (await c.query(`SELECT ${HORSE_COLS}, ${today} AS "todaySessions", ${ahead} AS "upcomingRides" FROM horses h WHERE ${where} ORDER BY h.name, h.id LIMIT $4 OFFSET $5`, [...args, q.limit ?? LIMITS.horseListMax, q.offset, user.role === ROLE.COACH ? user.id : null])).rows;
      const counts: Record<string, number> = {};
      for (const r of (await c.query(`SELECT status::text AS status, count(*)::int AS n FROM horses WHERE branch_id = $1 GROUP BY status`, [branchId])).rows) counts[r.status] = r.n;
      const workingToday = Number((await c.query(`SELECT count(*) AS n FROM horses h WHERE h.branch_id = $1 AND ${today} > 0`, [branchId])).rows[0].n);
      return { total, horses, counts, workingToday };
    });
  }

  async get(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const h = (await c.query(`SELECT ${HORSE_COLS} FROM horses h WHERE h.id = $1`, [id])).rows[0];
      if (!h) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      return h;
    });
  }

  /**
   * Saves the horse's levels, when the request names them. Limits sent here are the horse's own ones (empty takes the levels' again),
   * and the riders and limits of its levels are then copied onto the horse.
   */
  private async saveLevels(c: Tx, id: string, b: Record<string, unknown>) {
    const wanted = askedLevels(b as Parameters<typeof askedLevels>[0]);
    if (wanted) await c.query(`UPDATE horses SET levels = ARRAY(SELECT x FROM unnest($2::level[]) AS x ORDER BY x) WHERE id = $1`, [id, wanted]);
    const h = (await c.query(`SELECT branch_id AS "branchId", own_limits AS own FROM horses WHERE id = $1`, [id])).rows[0];
    const own: Record<string, unknown> = { ...h.own };
    for (const k of OWN_LIMITS) {
      if (b[k] === undefined) continue;
      if (b[k] === null) delete own[k];
      else own[k] = b[k];
    }
    await c.query(`UPDATE horses SET own_limits = $2::jsonb WHERE id = $1`, [id, JSON.stringify(own)]);
    await applyHorseLevels(c, h.branchId, { horseId: id });
  }

  /** The ride types the horse is approved for, when the request names them. They must be ride types of the horse's own branch. */
  private async saveRideTypes(c: Tx, id: string, branchId: string, ids: string[] | undefined) {
    if (ids === undefined) return;
    if (ids.length) {
      const found = (await c.query(`SELECT count(*)::int AS n FROM ride_types WHERE id = ANY($1::uuid[]) AND branch_id = $2`, [ids, branchId])).rows[0].n as number;
      if (found !== ids.length) throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: 'rideTypeIds', message: 'must be ride types of this branch' }] });
    }
    await c.query(`DELETE FROM horse_ride_types WHERE horse_id = $1 AND NOT (ride_type_id = ANY($2::uuid[]))`, [id, ids]);
    await c.query(`INSERT INTO horse_ride_types (horse_id, ride_type_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [id, ids]);
  }

  private async saveProfile(c: Tx, id: string, b: Record<string, unknown>, userId: string) {
    const keys = Object.keys(PROFILE).filter((k) => b[k] !== undefined);
    if (!keys.length) return;
    const before = (await c.query(`SELECT stable, stall FROM horses WHERE id = $1`, [id])).rows[0];
    await c.query(`UPDATE horses SET ${keys.map((k, i) => `${PROFILE[k]} = $${i + 2}${k === 'formats' ? '::class_format[]' : ''}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => b[k])]);
    const after = (await c.query(`SELECT stable, stall FROM horses WHERE id = $1`, [id])).rows[0];
    // Every change of stable or stall is kept (HOR-001, movement history).
    if (before.stable !== after.stable || before.stall !== after.stall) await c.query(`INSERT INTO horse_moves (horse_id, stable, stall, moved_by) VALUES ($1,$2,$3,$4)`, [id, after.stable, after.stall, userId]);
  }

  /** Care given, what is next due, and where the horse has been (HOR-005, HOR-006). */
  async record(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      if (!(await c.query(`SELECT 1 FROM horses WHERE id = $1`, [id])).rowCount) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      const care = (await c.query(`SELECT e.id, e.kind, to_char(e.happened_on, 'YYYY-MM-DD') AS "happenedOn", to_char(e.due_on, 'YYYY-MM-DD') AS "dueOn", e.notes, a.full_name AS "recordedBy" FROM horse_care_events e LEFT JOIN accounts a ON a.id = e.recorded_by WHERE e.horse_id = $1 ORDER BY e.happened_on DESC, e.recorded_at DESC LIMIT 200`, [id])).rows;
      const moves = (await c.query(`SELECT m.id, m.stable, m.stall, m.moved_at AS "movedAt", a.full_name AS "movedBy" FROM horse_moves m LEFT JOIN accounts a ON a.id = m.moved_by WHERE m.horse_id = $1 ORDER BY m.moved_at DESC LIMIT 100`, [id])).rows;
      const statuses = (await c.query(`SELECT l.id::text AS id, l.at, l.detail, a.full_name AS "actorName" FROM audit_log l LEFT JOIN accounts a ON a.id = l.actor_account_id WHERE l.entity = $2 AND l.entity_id = $1 AND l.action = $3 ORDER BY l.id DESC LIMIT 100`, [id, ENTITY.HORSE, AUDIT.HORSE_STATUS])).rows;
      return { care, moves, statuses };
    });
  }

  async addCare(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(AddCare, body);
    if (b.dueOn && b.dueOn < b.happenedOn) throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: 'dueOn', message: 'must not be before the day it happened' }] });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const h = (await c.query(`SELECT branch_id AS "branchId" FROM horses WHERE id = $1`, [id])).rows[0];
      if (!h) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      const made: string = (await c.query(`INSERT INTO horse_care_events (horse_id, kind, happened_on, due_on, notes, recorded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [id, b.kind, b.happenedOn, b.dueOn ?? null, b.notes ?? null, user.id])).rows[0].id;
      await writeAudit(c, user, h.branchId, 'horse.care', ENTITY.HORSE, id, { kind: b.kind, happenedOn: b.happenedOn, dueOn: b.dueOn ?? null });
      return { id: made };
    });
  }

  async create(body: unknown, user: AuthUser) {
    const b = parse(CreateHorse, body);
    const branchId = branchFor(b.branchId, user);
    try {
      return await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
        const id: string = (await c.query(`INSERT INTO horses (branch_id, name, notes) VALUES ($1,$2,$3) RETURNING id`, [branchId, b.name, b.notes ?? null])).rows[0].id;
        await this.saveProfile(c, id, b, user.id);
        await this.saveLevels(c, id, b);
        await this.saveRideTypes(c, id, branchId, b.rideTypeIds);
        await writeAudit(c, user, branchId, AUDIT.HORSE_CREATE, ENTITY.HORSE, id, { name: b.name });
        return { id };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) throw new ConflictException('A horse with that name already exists in this branch.');
      throw e;
    }
  }

  async update(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(UpdateHorse, body);
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const h = (await c.query(`SELECT id, branch_id AS "branchId", status FROM horses WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!h) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
        if (HORSE_FINAL_STATUSES.includes(h.status)) throw new ConflictException(finalHorse(h.status, 'edited'));
        const sets: string[] = [];
        const params: unknown[] = [id];
        const col = { name: 'name = $', notes: 'notes = $' } as const;
        for (const key of ['name', 'notes'] as const) {
          if (!(key in b)) continue;
          params.push(b[key]);
          sets.push(`${col[key]}${params.length}`);
        }
        if (sets.length) await c.query(`UPDATE horses SET ${sets.join(', ')} WHERE id = $1`, params);
        await this.saveProfile(c, id, b, user.id);
        await this.saveLevels(c, id, b);
        await this.saveRideTypes(c, id, h.branchId, b.rideTypeIds);
        await writeAudit(c, user, h.branchId, AUDIT.HORSE_UPDATE, ENTITY.HORSE, id, { fields: Object.keys(b) });
        return (await c.query(`SELECT ${HORSE_COLS} FROM horses h WHERE h.id = $1`, [id])).rows[0];
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) throw new ConflictException('A horse with that name already exists in this branch.');
      throw e;
    }
  }

  /**
   * Changing a horse's status never silently cancels its work. If it still has classes ahead, they are listed so staff can pick another horse.
   * Retiring is for managers; the stable team can mark rest, training, medical hold or injury.
   */
  async setStatus(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetHorseStatus, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const h = (await c.query(`SELECT id, branch_id AS "branchId", status FROM horses WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!h) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      if (HORSE_FINAL_STATUSES.includes(h.status)) throw new ConflictException(finalHorse(h.status, 'changed'));
      if (HORSE_FINAL_STATUSES.includes(b.status) && user.role !== ROLE.MANAGER && user.role !== ROLE.OWNER) {
        throw new ForbiddenException(b.status === HORSE_STATUS.DECEASED ? 'Only a manager can record that a horse has died.' : 'Only a manager can retire a horse.');
      }
      if (h.status === b.status) throw new ConflictException(problem(`The horse is already ${b.status}.`, HORSE_PROBLEM.SAME_STATUS));
      if (b.status !== HORSE_STATUS.AVAILABLE && !b.reason) {
        throw new BadRequestException({ message: 'A reason is required.', problems: [{ field: 'reason', message: 'is required unless making the horse available' }] });
      }
      await c.query(`UPDATE horses SET status = $2 WHERE id = $1`, [id, b.status]);
      await writeAudit(c, user, h.branchId, AUDIT.HORSE_STATUS, ENTITY.HORSE, id, { from: h.status, to: b.status, reason: b.reason ?? null });
      const affected =
        b.status === HORSE_STATUS.AVAILABLE
          ? []
          : (
              await c.query(
                `SELECT ha.id AS "assignmentId", o.id AS "occurrenceId", o.title, lower(o.during) AS "startsAt"
                   FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id
                  WHERE ha.horse_id = $1 AND upper(o.during) > now() AND o.status = ANY($2::occurrence_status[]) ORDER BY lower(o.during)`,
                [id, [OCCURRENCE_STATUS.PUBLISHED, OCCURRENCE_STATUS.IN_PROGRESS]],
              )
            ).rows;
      return { id, status: b.status, affectedClasses: affected };
    });
  }

  /** A horse's sessions in a date range, with a count per day, so the stable can see whether it is being overworked. */
  async workload(rawId: string, query: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const q = parse(WorkloadQuery, query);
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    if (to <= from) throw new BadRequestException({ message: 'The end must be after the start.', problems: [{ field: 'to', message: 'must be after from' }] });
    if (to - from > LIMITS.workloadMaxRangeDays * MS.day) throw new BadRequestException({ message: `The range may be at most ${LIMITS.workloadMaxRangeDays} days.`, problems: [{ field: 'to', message: 'range too long' }] });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const h = (await c.query(`SELECT h.id, h.name, b.time_zone AS tz FROM horses h JOIN branches b ON b.id = h.branch_id WHERE h.id = $1`, [id])).rows[0];
      if (!h) throw new NotFoundException(problem('Horse not found.', HORSE_PROBLEM.HORSE_NOT_FOUND));
      const sessions = (
        await c.query(
          `SELECT ha.id AS "assignmentId", o.id AS "occurrenceId", o.title, ${epochMs('lower(o.during)')} AS "startsAt", ${epochMs('upper(o.during)')} AS "endsAt",
                  to_char(lower(o.during) AT TIME ZONE $4, 'YYYY-MM-DD') AS day, r.full_name AS "riderName"
             FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id LEFT JOIN riders r ON r.id = ha.rider_id
            WHERE ha.horse_id = $1 AND ha.during && tstzrange($2::timestamptz, $3::timestamptz) AND o.status <> $5 ORDER BY lower(o.during)`,
          [id, iso(from), iso(to), h.tz, OCCURRENCE_STATUS.CANCELLED],
        )
      ).rows.map((s) => ({ ...s, startsAt: Number(s.startsAt), endsAt: Number(s.endsAt) }));
      const perDay: Record<string, number> = {};
      for (const s of sessions) perDay[s.day] = (perDay[s.day] ?? 0) + 1;
      return { horse: { id: h.id, name: h.name }, total: sessions.length, perDay, sessions };
    });
  }
}
