// "Cancel rides": every ride on one day, in all places or some, with those places then taking no bookings that day.
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import type { Tx } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { ADMIN_PROBLEM, AUDIT, ENTITY } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { CancelDay, DayQuery, DayRides } from './branches.schemas.ts';
import { cancelRides, matters, ridesInTheWay } from './cancel-rides.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });

@Injectable()
export class DayCancelService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /** The day as moments in time, and the places it can be about: those in use, and any other with a ride that day. */
  private async day(c: Tx, branchId: string, date: string) {
    const d = (await c.query(
      `SELECT ($1::date)::timestamp AT TIME ZONE time_zone AS "from", ($1::date + 1)::timestamp AT TIME ZONE time_zone AS "to" FROM branches WHERE id = $2`, [date, branchId],
    )).rows[0] as { from: Date; to: Date };
    if (d.to.getTime() <= Date.now()) throw new UnprocessableEntityException(problem('That day is already over.', ADMIN_PROBLEM.CLOSURE_IN_PAST));
    const places = (await c.query(
      `SELECT a.id, a.name, a.off_site AS outdoor FROM arenas a WHERE a.branch_id = $1 AND a.removed_at IS NULL AND (a.active
          OR EXISTS (SELECT 1 FROM occurrences o WHERE o.arena_id = a.id AND o.status <> 'cancelled' AND o.during && tstzrange($2, $3)))
        ORDER BY a.off_site, lower(a.name)`, [branchId, d.from, d.to],
    )).rows as { id: string; name: string; outdoor: boolean }[];
    return { from: d.from.toISOString(), to: d.to.toISOString(), places };
  }

  private chosen(places: { id: string; name: string }[], ids: string[]) {
    if (!ids.length) return places;
    const found = places.filter((p) => ids.includes(p.id));
    if (found.length !== new Set(ids).size) throw new NotFoundException(problem('Arena not found.', ADMIN_PROBLEM.ARENA_NOT_FOUND));
    return found;
  }

  /** The places to choose from, and those already taking no bookings that day. */
  async places(query: unknown, user: AuthUser) {
    const q = parse(DayQuery, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const d = await this.day(c, branchId, q.date);
      const blocked = (await c.query(
        `SELECT x.id AS "closureId", a.id AS "placeId", a.name, x.reason FROM arena_closures x JOIN arenas a ON a.id = x.arena_id
          WHERE a.id = ANY ($1::uuid[]) AND x.during @> tstzrange($2::timestamptz, $3::timestamptz) ORDER BY lower(a.name)`,
        [d.places.map((p) => p.id), d.from, d.to],
      )).rows;
      return { places: d.places, blocked };
    });
  }

  /** What would be cancelled. Changes nothing. */
  async preview(body: unknown, user: AuthUser) {
    const b = parse(DayRides, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const d = await this.day(c, branchId, b.date);
      const places = this.chosen(d.places, b.placeIds);
      return { places: places.map((p) => p.name), rides: (await ridesInTheWay(c, places.map((p) => p.id), d.from, d.to)).filter(matters) };
    });
  }

  /** Blocks the places for the day and cancels their rides, all saved together. */
  async cancel(body: unknown, user: AuthUser) {
    const b = parse(CancelDay, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const d = await this.day(c, branchId, b.date);
      const places = this.chosen(d.places, b.placeIds);
      const ids = places.map((p) => p.id);
      // The places are locked, so a closure or a second press waits for this one.
      await c.query(`SELECT 1 FROM arenas WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
      for (const id of ids) {
        const made = (await c.query(
          `INSERT INTO arena_closures (arena_id, during, reason) SELECT $1, tstzrange($2::timestamptz, $3::timestamptz), $4
             WHERE NOT EXISTS (SELECT 1 FROM arena_closures WHERE arena_id = $1 AND during @> tstzrange($2::timestamptz, $3::timestamptz)) RETURNING id`,
          [id, d.from, d.to, b.reason],
        )).rows[0] as { id: string } | undefined;
        if (made) await writeAudit(c, user, branchId, AUDIT.CLOSURE_CREATE, ENTITY.ARENA_CLOSURE, made.id, { arenaId: id, from: d.from, to: d.to, reason: b.reason });
      }
      const cancelled = await cancelRides(c, await ridesInTheWay(c, ids, d.from, d.to), { branchId, reason: b.reason, key: `day:${randomUUID()}` }, user);
      return { ridesCancelled: cancelled, blocked: places.map((p) => p.name) };
    });
  }
}
