import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import type { Tx } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { ENTITY, LEVELS } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';

const whole = (min: number, max: number) => z.number().int().min(min).max(max).nullable().default(null);
const Query = z.object({ branchId: uuid.optional() });
const Level = z.enum(LEVELS);
const Save = z.object({
  branchId: uuid.optional(),
  /** Which riders a horse of this level may carry. */
  riderLevels: z.array(Level).min(1, 'choose at least one rider level').max(LEVELS.length).refine((a) => new Set(a).size === a.length, 'must not repeat a level'),
  maxRiderWeightKg: whole(10, 250), minRiderAge: whole(0, 99), maxSessionsPerDay: whole(1, 20), maxSessionsPerWeek: whole(1, 100),
  minRestMinutes: whole(0, 720),
});

/**
 * Copies the limits of a horse's levels onto the horse (one horse, or every horse that has a level). A horse can have several levels:
 * it carries the riders of all of them, and where the levels' limits differ the strictest applies (the lightest rider, the oldest
 * youngest rider, the fewest sessions, the longest rest). A limit of the horse's own wins over the levels'. A level not set up yet carries only its own
 * riders and adds no limit.
 */
export async function applyHorseLevels(c: Tx, branchId: string, which: { horseId?: string; level?: string }) {
  await c.query(
    `UPDATE horses h SET
       suitable_levels = m.riders,
       max_rider_weight_kg = coalesce((h.own_limits->>'maxRiderWeightKg')::int, m.max_kg),
       min_rider_age = coalesce((h.own_limits->>'minRiderAge')::int, m.min_age),
       max_sessions_per_day = coalesce((h.own_limits->>'maxSessionsPerDay')::int, m.per_day),
       max_sessions_per_week = coalesce((h.own_limits->>'maxSessionsPerWeek')::int, m.per_week),
       min_rest_minutes = coalesce((h.own_limits->>'minRestMinutes')::int, m.rest)
     FROM (
       SELECT x.id,
         ARRAY(SELECT DISTINCT r FROM unnest(x.levels) AS lv LEFT JOIN horse_levels l ON l.branch_id = x.branch_id AND l.level = lv
                 CROSS JOIN LATERAL unnest(coalesce(l.rider_levels, ARRAY[lv])) AS r ORDER BY r) AS riders,
         (SELECT min(l.max_rider_weight_kg) FROM horse_levels l WHERE l.branch_id = x.branch_id AND l.level = ANY(x.levels)) AS max_kg,
         (SELECT max(l.min_rider_age) FROM horse_levels l WHERE l.branch_id = x.branch_id AND l.level = ANY(x.levels)) AS min_age,
         (SELECT min(l.max_sessions_per_day) FROM horse_levels l WHERE l.branch_id = x.branch_id AND l.level = ANY(x.levels)) AS per_day,
         (SELECT min(l.max_sessions_per_week) FROM horse_levels l WHERE l.branch_id = x.branch_id AND l.level = ANY(x.levels)) AS per_week,
         (SELECT max(l.min_rest_minutes) FROM horse_levels l WHERE l.branch_id = x.branch_id AND l.level = ANY(x.levels)) AS rest
       FROM horses x
       WHERE x.branch_id = $1 AND cardinality(x.levels) > 0 AND ($2::uuid IS NULL OR x.id = $2) AND ($3::level IS NULL OR $3 = ANY(x.levels))
     ) m
     WHERE m.id = h.id`,
    [branchId, which.horseId ?? null, which.level ?? null],
  );
}

@Injectable()
export class HorseLevelsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /** All three levels, set up or not. */
  async list(query: unknown, user: AuthUser) {
    const branchId = branchFor(parse(Query, query).branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT level::text AS level, rider_levels::text[] AS "riderLevels", max_rider_weight_kg AS "maxRiderWeightKg", min_rider_age AS "minRiderAge",
                  max_sessions_per_day AS "maxSessionsPerDay", max_sessions_per_week AS "maxSessionsPerWeek", min_rest_minutes AS "minRestMinutes" FROM horse_levels WHERE branch_id = $1`,
          [branchId],
        )
      ).rows;
      return {
        levels: LEVELS.map((level) => rows.find((r) => r.level === level) ?? { level, riderLevels: [level], maxRiderWeightKg: null, minRiderAge: null, maxSessionsPerDay: null, maxSessionsPerWeek: null, minRestMinutes: null }),
      };
    });
  }

  async save(rawLevel: string, body: unknown, user: AuthUser) {
    const level = parse(Level, rawLevel);
    const b = parse(Save, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      await c.query(
        `INSERT INTO horse_levels (branch_id, level, rider_levels, max_rider_weight_kg, min_rider_age, max_sessions_per_day, max_sessions_per_week, min_rest_minutes)
         VALUES ($1,$2,$3::level[],$4,$5,$6,$7,$8)
         ON CONFLICT (branch_id, level) DO UPDATE SET rider_levels = excluded.rider_levels, max_rider_weight_kg = excluded.max_rider_weight_kg,
           min_rider_age = excluded.min_rider_age, max_sessions_per_day = excluded.max_sessions_per_day, max_sessions_per_week = excluded.max_sessions_per_week,
           min_rest_minutes = excluded.min_rest_minutes`,
        [branchId, level, b.riderLevels, b.maxRiderWeightKg, b.minRiderAge, b.maxSessionsPerDay, b.maxSessionsPerWeek, b.minRestMinutes],
      );
      await applyHorseLevels(c, branchId, { level });
      await writeAudit(c, user, branchId, 'horse.level_settings', ENTITY.BRANCH, branchId, { level, ...b });
      return { level };
    });
  }
}
