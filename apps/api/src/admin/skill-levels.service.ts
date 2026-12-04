import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import { DbService } from '../db/db.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';

const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
const name = z.string().trim().max(40);
const Query = z.object({ branchId: uuid.optional() });
const Save = z.object({ branchId: uuid.optional(), names: z.object({ beginner: name, intermediate: name, advanced: name }).partial() });

/** The three skill levels under the club's own names. The levels themselves, and the rules that follow them, are fixed. */
@Injectable()
export class SkillLevelsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const branchId = branchFor(parse(Query, query).branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const own = new Map((await c.query(`SELECT level::text AS level, name FROM skill_level_names WHERE branch_id = $1`, [branchId])).rows.map((r) => [r.level as string, r.name as string]));
      return { levels: LEVELS.map((level) => ({ level, name: own.get(level) ?? null })) };
    });
  }

  /** An empty name goes back to the usual one. */
  async save(body: unknown, user: AuthUser) {
    const b = parse(Save, body);
    const branchId = branchFor(b.branchId, user);
    await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      for (const level of LEVELS) {
        const given = b.names[level];
        if (given === undefined) continue;
        if (!given) await c.query(`DELETE FROM skill_level_names WHERE branch_id = $1 AND level = $2`, [branchId, level]);
        else await c.query(`INSERT INTO skill_level_names (branch_id, level, name) VALUES ($1,$2,$3) ON CONFLICT (branch_id, level) DO UPDATE SET name = excluded.name`, [branchId, level, given]);
      }
      await writeAudit(c, user, branchId, 'skill_levels.rename', 'branch', branchId, b.names);
    });
    return this.list({ branchId }, user);
  }
}
