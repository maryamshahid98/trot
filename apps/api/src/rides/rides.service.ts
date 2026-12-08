import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { slotsSql } from '../common/hours.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, ENTITY, LIMITS, OCCURRENCE_STATUS, PG_ERROR, RIDE_FORMAT, RIDE_PROBLEM, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { ScheduleService } from '../schedule/schedule.service.ts';
import type { PrepareRide } from '../schedule/schedule.service.ts';
import { CreateRide, CreateRideType, IdParam, ListRideTypes, UpdateRideType } from './rides.schemas.ts';
import { pgErrorCode } from '../common/errors.ts';
import type { Tx } from '../common/sql.ts';

const problem = (message: string, code: string, field?: string) => ({ message, problems: [{ code, ...(field ? { field } : {}), message }] });
const COLUMNS = `id, branch_id AS "branchId", name, description, price_minor AS "priceMinor", duration_minutes AS "durationMinutes", discount_percent AS "discountPercent", round(price_minor * (100 - discount_percent) / 100.0)::int AS "finalPriceMinor",
  min_level AS "minLevel", min_age_years AS "minAgeYears", active, to_char(active_from, 'YYYY-MM-DD') AS "activeFrom", to_char(active_to, 'YYYY-MM-DD') AS "activeTo",
  arena_id AS "arenaId", max_rider_weight_kg AS "maxRiderWeightKg", book_until_hours AS "bookUntilHours", cancel_hours AS "cancelHours", horse_required AS "horseRequired", trial, any_arena AS "anyArena", package_adjust AS "packageAdjust", own_package_only AS "ownPackageOnly", in_arena AS "inArena", location, outdoor_capacity AS "outdoorCapacity",
  ARRAY(SELECT x.arena_id FROM ride_type_arenas x WHERE x.ride_type_id = ride_types.id ORDER BY x.arena_id) AS "arenaIds",
  (SELECT json_build_object('weekdays', p.slot_weekdays, 'hours', ${slotsSql('p.id')},
            'coachIds', ARRAY(SELECT x.coach_id FROM arena_coaches x WHERE x.arena_id = p.id ORDER BY x.coach_id))
     FROM arenas p WHERE NOT ride_types.in_arena AND p.branch_id = ride_types.branch_id AND p.off_site AND p.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM arena_hours h WHERE h.arena_id = p.id) AND lower(p.name) = lower(btrim(ride_types.location))) AS "slotPlan"`;
const EXTRA: Record<string, string> = { arenaId: 'arena_id', maxRiderWeightKg: 'max_rider_weight_kg', bookUntilHours: 'book_until_hours', cancelHours: 'cancel_hours', horseRequired: 'horse_required', trial: 'trial', anyArena: 'any_arena', discountPercent: 'discount_percent', packageAdjust: 'package_adjust', ownPackageOnly: 'own_package_only', inArena: 'in_arena', location: 'location', outdoorCapacity: 'outdoor_capacity' };

/** Request field -> column. Only these names are ever put into the UPDATE, never anything the caller typed. */
const COLUMN_OF: Record<string, string> = {
  name: 'name', description: 'description', priceMinor: 'price_minor', durationMinutes: 'duration_minutes',
  minLevel: 'min_level', minAgeYears: 'min_age_years', active: 'active', activeFrom: 'active_from', activeTo: 'active_to', ...EXTRA,
};
/** Changing any of these never touches a ride that is already scheduled: the ride holds its own copy. */
const NOTE = 'Rides already scheduled keep the price, length and rules they were scheduled with.';

function checkDates(from: string | null | undefined, to: string | null | undefined) {
  if (from && to && to < from) throw new BadRequestException(problem('The last day must not be before the first day.', RIDE_PROBLEM.BAD_DATES, 'activeTo'));
}

@Injectable()
export class RidesService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(ScheduleService) private readonly schedules: ScheduleService,
  ) {}

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListRideTypes, query);
    const branchId = branchFor(q.branchId, user);
    // A customer only ever sees what is on sale, whatever they ask for.
    const all = user.role !== ROLE.CUSTOMER && q.includeInactive === 'true';
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (await c.query(`SELECT ${COLUMNS} FROM ride_types WHERE branch_id = $1 AND ($2::boolean OR active) ORDER BY lower(name) LIMIT $3`, [branchId, all, LIMITS.rideTypesListMax])).rows;
      return { rideTypes: rows };
    });
  }

  async get(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const row = (await c.query(`SELECT ${COLUMNS} FROM ride_types WHERE id = $1 AND ($2::boolean OR active)`, [id, user.role !== ROLE.CUSTOMER])).rows[0];
      if (!row) throw new NotFoundException('Ride type not found.');
      return row;
    });
  }

  async create(body: unknown, user: AuthUser) {
    const b = parse(CreateRideType, body);
    const branchId = branchFor(b.branchId, user);
    checkDates(b.activeFrom, b.activeTo);
    try {
      return await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
        const id: string = (
          await c.query(
            `INSERT INTO ride_types (branch_id, name, description, price_minor, duration_minutes, min_level, min_age_years, active_from, active_to)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
            [branchId, b.name, b.description ?? null, b.priceMinor, b.durationMinutes, b.minLevel, b.minAgeYears ?? null, b.activeFrom ?? null, b.activeTo ?? null],
          )
        ).rows[0].id;
        const given = b as Record<string, unknown>;
        const keys = Object.keys(EXTRA).filter((k) => given[k] !== undefined);
        if (keys.length) await c.query(`UPDATE ride_types SET ${keys.map((k, i) => `${EXTRA[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => given[k])]);
        if (b.arenaIds) await this.saveArenas(c, id, branchId, b.arenaIds);
        await writeAudit(c, user, branchId, AUDIT.RIDE_TYPE_CREATE, ENTITY.RIDE_TYPE, id, { name: b.name, priceMinor: b.priceMinor, durationMinutes: b.durationMinutes });
        return { id };
      });
    } catch (e: unknown) {
      throw this.dbError(e);
    }
  }

  async update(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(UpdateRideType, body);
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const row = (await c.query(`SELECT ${COLUMNS} FROM ride_types WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (!row) throw new NotFoundException('Ride type not found.');
        const next = { ...row, ...b };
        checkDates(next.activeFrom, next.activeTo);

        const keys = Object.keys(b).filter((k) => k in COLUMN_OF);
        const sets = keys.map((k, i) => `${COLUMN_OF[k]} = $${i + 2}`);
        if (sets.length) await c.query(`UPDATE ride_types SET ${sets.join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as Record<string, unknown>)[k])]);
        if (b.arenaIds) await this.saveArenas(c, id, row.branchId, b.arenaIds);
        const changed = keys.filter((k) => (b as Record<string, unknown>)[k] !== row[k]);
        // A ride goes by its type's name on every screen, so a new name reaches the rides already on the calendar.
        if (changed.includes('name')) await c.query(`UPDATE occurrences SET title = $2 WHERE ride_type_id = $1`, [id, next.name]);
        // Money and safety settings are recorded with their old and new value. Free text is not copied into the log.
        const detail: Record<string, unknown> = { changed };
        for (const k of ['priceMinor', 'discountPercent', 'packageAdjust', 'ownPackageOnly', 'durationMinutes', 'minLevel', 'minAgeYears', 'active', 'activeFrom', 'activeTo']) {
          if (changed.includes(k)) detail[k] = { from: row[k], to: (b as Record<string, unknown>)[k] };
        }
        await writeAudit(c, user, row.branchId, AUDIT.RIDE_TYPE_UPDATE, ENTITY.RIDE_TYPE, id, detail);
        return { id, changed, note: NOTE };
      });
    } catch (e: unknown) {
      throw this.dbError(e);
    }
  }

  /**
   * Schedules one ride from a ride type. The ride copies the type's price (after its discount), length, level and minimum age,
   * then goes through the same checks as a class: location and guide must be free, open and in this branch.
   */
  async schedule(body: unknown, user: AuthUser) {
    const b = parse(CreateRide, body);
    return this.schedules.createOccurrence(
      {
        branchId: b.branchId, title: '', arenaId: b.arenaId, coachId: b.coachId, format: RIDE_FORMAT, minLevel: 'beginner', status: b.status,
        startsAt: b.startsAt, endsAt: b.startsAt, capacity: 1, priceMinor: 0, override: b.override,
      },
      user,
      this.fromType(b),
    );
  }

  /** Fills a session from its ride type, inside the transaction that saves it. */
  fromType(b: { rideTypeId: string; startsAt: string; capacity?: number; status: string }): PrepareRide {
    const startsAtMs = Date.parse(b.startsAt);
    return async (c, branchId, where) => {
      const t = (
        await c.query(
          `SELECT id, name, round(price_minor * (100 - discount_percent) / 100.0)::int AS "priceMinor", duration_minutes AS "durationMinutes", min_level AS "minLevel", min_age_years AS "minAgeYears", active,
                  to_char(active_from, 'YYYY-MM-DD') AS "activeFrom", to_char(active_to, 'YYYY-MM-DD') AS "activeTo",
                  max_rider_weight_kg AS "maxRiderWeightKg", book_until_hours AS "bookUntilHours", cancel_hours AS "cancelHours", horse_required AS "horseRequired", trial, any_arena AS "anyArena", package_adjust AS "packageAdjust"
             FROM ride_types WHERE id = $1 AND branch_id = $2 FOR SHARE`,
          [b.rideTypeId, branchId],
        )
      ).rows[0];
      if (!t) throw new NotFoundException(problem('That ride type does not exist in this branch.', RIDE_PROBLEM.RIDE_TYPE_NOT_FOUND, 'rideTypeId'));
      if (!t.active) throw new UnprocessableEntityException(problem('This ride type is switched off.', RIDE_PROBLEM.RIDE_TYPE_INACTIVE, 'rideTypeId'));

      // "Open from / until" are calendar days on the branch's own clock.
      const day: string = (
        await c.query(`SELECT to_char(($1::timestamptz AT TIME ZONE time_zone), 'YYYY-MM-DD') AS d FROM branches WHERE id = $2`, [new Date(startsAtMs).toISOString(), branchId])
      ).rows[0].d;
      if ((t.activeFrom && day < t.activeFrom) || (t.activeTo && day > t.activeTo)) {
        throw new UnprocessableEntityException(problem(`This ride type is only offered from ${t.activeFrom ?? 'the start'} to ${t.activeTo ?? 'no end date'}.`, RIDE_PROBLEM.OUTSIDE_ACTIVE_DATES, 'startsAt'));
      }
      // Every ride needs a horse, and horses are assigned to a ride that exists, so it starts as a draft (RIDE-003).
      if (t.horseRequired && b.status === OCCURRENCE_STATUS.PUBLISHED) {
        throw new UnprocessableEntityException(problem('Save this ride as a draft, assign its horses, then publish it.', 'HORSE_REQUIRED', 'status'));
      }
      // The places of a ride are the places of its arena, one for each horse it can take out at once. A smaller number may be asked for.
      const arena = (await c.query(`SELECT max_capacity AS n FROM arenas WHERE id = $1 AND branch_id = $2`, [where.arenaId, branchId])).rows[0] as { n: number } | undefined;
      // A ride that runs in any arena takes the level of the arena it runs in (the first one, where an arena takes several).
      if (t.anyArena) {
        const level = (await c.query(`SELECT l::text AS level FROM arenas a, unnest(a.supported_levels) AS l WHERE a.id = $1 AND a.branch_id = $2 ORDER BY l LIMIT 1`, [where.arenaId, branchId])).rows[0]?.level;
        if (level) t.minLevel = level;
      }
      return {
        extra: { max_rider_weight_kg: t.maxRiderWeightKg, book_until_hours: t.bookUntilHours, cancel_hours: t.cancelHours, horse_required: t.horseRequired, package_adjust: t.packageAdjust },
        rideTypeId: t.id,
        minAgeYears: t.minAgeYears,
        spec: {
          title: t.name,
          minLevel: t.minLevel,
          capacity: b.capacity ?? arena?.n ?? 1,
          priceMinor: t.priceMinor,
          endsAt: new Date(startsAtMs + t.durationMinutes * MS.minute).toISOString(),
        },
      };
    };
  }

  private async saveArenas(c: Tx, rideTypeId: string, branchId: string, arenaIds: string[]) {
    const known = (await c.query(`SELECT count(*)::int AS n FROM arenas WHERE branch_id = $1 AND removed_at IS NULL AND NOT off_site AND id = ANY($2::uuid[])`, [branchId, arenaIds])).rows[0].n as number;
    if (known !== arenaIds.length) throw new BadRequestException(problem('Choose arenas of this branch.', 'ARENA_NOT_FOUND', 'arenaIds'));
    await c.query(`DELETE FROM ride_type_arenas WHERE ride_type_id = $1`, [rideTypeId]);
    for (const arenaId of arenaIds) await c.query(`INSERT INTO ride_type_arenas (ride_type_id, arena_id) VALUES ($1,$2)`, [rideTypeId, arenaId]);
  }

  private dbError(e: unknown) {
    if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) return new ConflictException(problem('This branch already has a ride type with that name.', RIDE_PROBLEM.NAME_TAKEN, 'name'));
    if (pgErrorCode(e) === PG_ERROR.INSUFFICIENT_PRIVILEGE) return new ForbiddenException('That is outside the branches you may work in.');
    return e;
  }
}
