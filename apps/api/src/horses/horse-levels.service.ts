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
});

/**
 * Copies the level's limits onto its horses (one horse, or every horse of a level). A limit of the horse's own wins over
 * the level's; a level not set up yet carries only its own riders and adds no limit.
 */
export async function applyHorseLevels(c: Tx, branchId: string, which: { horseId?: string; level?: string }) {
  await c.query(
    `UPDATE horses h SET
       suitable_levels = coalesce(l.rider_levels, ARRAY[h.level]),
       max_rider_weight_kg = coalesce((h.own_limits->>'maxRiderWeightKg')::int, l.max_rider_weight_kg),
       min_rider_age = coalesce((h.own_limits->>'minRiderAge')::int, l.min_rider_age),
       max_sessions_per_day = coalesce((h.own_limits->>'maxSessionsPerDay')::int, l.max_sessions_per_day),
       max_sessions_per_week = coalesce((h.own_limits->>'maxSessionsPerWeek')::int, l.max_sessions_per_week)
     FROM horses x LEFT JOIN horse_levels l ON l.branch_id = x.branch_id AND l.level = x.level
     WHERE x.id = h.id AND h.branch_id = $1 AND h.level IS NOT NULL AND ($2::uuid IS NULL OR h.id = $2) AND ($3::level IS NULL OR h.level = $3)`,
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
                  max_sessions_per_day AS "maxSessionsPerDay", max_sessions_per_week AS "maxSessionsPerWeek" FROM horse_levels WHERE branch_id = $1`,
          [branchId],
        )
      ).rows;
      return {
        levels: LEVELS.map((level) => rows.find((r) => r.level === level) ?? { level, riderLevels: [level], maxRiderWeightKg: null, minRiderAge: null, maxSessionsPerDay: null, maxSessionsPerWeek: null }),
      };
    });
  }

  async save(rawLevel: string, body: unknown, user: AuthUser) {
    const level = parse(Level, rawLevel);
    const b = parse(Save, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      await c.query(
        `INSERT INTO horse_levels (branch_id, level, rider_levels, max_rider_weight_kg, min_rider_age, max_sessions_per_day, max_sessions_per_week)
         VALUES ($1,$2,$3::level[],$4,$5,$6,$7)
         ON CONFLICT (branch_id, level) DO UPDATE SET rider_levels = excluded.rider_levels, max_rider_weight_kg = excluded.max_rider_weight_kg,
           min_rider_age = excluded.min_rider_age, max_sessions_per_day = excluded.max_sessions_per_day, max_sessions_per_week = excluded.max_sessions_per_week`,
        [branchId, level, b.riderLevels, b.maxRiderWeightKg, b.minRiderAge, b.maxSessionsPerDay, b.maxSessionsPerWeek],
      );
      await applyHorseLevels(c, branchId, { level });
      await writeAudit(c, user, branchId, 'horse.level_settings', ENTITY.BRANCH, branchId, { level, ...b });
      return { level };
    });
  }
}
