import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import { BASE_LEVELS, LEVELS } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';

const name = z.string().trim().max(40);
const Query = z.object({ branchId: uuid.optional() });
const Save = z.object({ branchId: uuid.optional(), names: z.partialRecord(z.enum(LEVELS), name) });
const problem = (message: string, code: string) => new UnprocessableEntityException({ message, problems: [{ code, message }] });
const isBase = (level: string) => (BASE_LEVELS as readonly string[]).includes(level);

/** The skill levels under the club's own names: the three usual ones, and any the club has added after them. Their order is fixed. */
@Injectable()
export class SkillLevelsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const branchId = branchFor(parse(Query, query).branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const own = new Map((await c.query(`SELECT level::text AS level, name FROM skill_level_names WHERE branch_id = $1`, [branchId])).rows.map((r) => [r.level as string, r.name as string]));
      return { levels: LEVELS.filter((level) => isBase(level) || own.has(level)).map((level) => ({ level, name: own.get(level) ?? null })) };
    });
  }

  /** Naming a spare level adds it. An empty name puts a usual level back to its usual name; an added level must keep one. */
  async save(body: unknown, user: AuthUser) {
    const b = parse(Save, body);
    const branchId = branchFor(b.branchId, user);
    await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      for (const level of LEVELS) {
        const given = b.names[level];
        if (given === undefined) continue;
        if (!given && !isBase(level)) throw problem('An added level needs a name.', 'LEVEL_NAME_REQUIRED');
        if (!given) await c.query(`DELETE FROM skill_level_names WHERE branch_id = $1 AND level = $2`, [branchId, level]);
        else await c.query(`INSERT INTO skill_level_names (branch_id, level, name) VALUES ($1,$2,$3) ON CONFLICT (branch_id, level) DO UPDATE SET name = excluded.name`, [branchId, level, given]);
      }
      // Levels are added one after another, and no two share a name.
      const rows = (await c.query(`SELECT level::text AS level, name FROM skill_level_names WHERE branch_id = $1`, [branchId])).rows as { level: string; name: string }[];
      const named = new Map(rows.map((r) => [r.level, r.name]));
      const added = LEVELS.filter((l) => !isBase(l));
      if (added.some((l, i) => i > 0 && named.has(l) && !named.has(added[i - 1]!))) throw problem('Add the levels in order.', 'LEVEL_ORDER');
      const shown = LEVELS.filter((l) => isBase(l) || named.has(l)).map((l) => (named.get(l) ?? l).toLowerCase());
      if (new Set(shown).size !== shown.length) throw problem('Two levels cannot have the same name.', 'LEVEL_NAME_TAKEN');
      await writeAudit(c, user, branchId, 'skill_levels.rename', 'branch', branchId, b.names);
    });
    return this.list({ branchId }, user);
  }
}
