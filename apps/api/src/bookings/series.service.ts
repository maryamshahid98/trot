import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { place, spotsLeft } from '@saddlio/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { loadPolicy } from '../common/policy.ts';
import { parse } from '../common/validate.ts';
import { OCCURRENCE_STATUS, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { SeriesCreate, SeriesPreview } from './bookings.schemas.ts';
import { BookingsService } from './bookings.service.ts';
import { evaluate, lockOccurrence, toOccurrence } from './core.ts';
import { canWaitForReview } from './review.ts';
import { limitReason, unpaidRoom } from './unpaid-limit.ts';

export type DateState = 'available' | 'full' | 'blocked' | 'no_session';
export interface SeriesDate { date: string; occurrenceId: string | null; startsAt: Date | null; state: DateState; reasons: { code: string; message: string }[] }

/** The same class or ride week after week ("the next 4 Sundays"). Each date is an ordinary booking with all the ordinary checks. */
@Injectable()
export class SeriesService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(BookingsService) private readonly bookings: BookingsService,
  ) {}

  /** What would happen on each date. Changes nothing. */
  async preview(body: unknown, user: AuthUser): Promise<{ dates: SeriesDate[] }> {
    const b = parse(SeriesPreview, body);
    const customer = user.role === ROLE.CUSTOMER;
    const now = Date.now();
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      // One row a week, on the branch's own clock. A week with several matching sessions takes the one in the same place.
      const weeks = (
        await c.query(
          `WITH base AS (
             SELECT o.branch_id, o.title, o.format, o.ride_type_id, o.arena_id, br.time_zone AS tz, lower(o.during) AT TIME ZONE br.time_zone AS local
               FROM occurrences o JOIN branches br ON br.id = o.branch_id
              WHERE o.id = $1 AND ($3::boolean = false OR o.status = $4))
           SELECT to_char(base.local + make_interval(weeks => n), 'YYYY-MM-DD') AS date, m.id AS "occurrenceId", m."startsAt"
             FROM base CROSS JOIN generate_series(0, $2::int - 1) AS n
             LEFT JOIN LATERAL (
               SELECT o.id, lower(o.during) AS "startsAt" FROM occurrences o
                WHERE o.branch_id = base.branch_id AND o.format = base.format AND o.title = base.title
                  AND o.ride_type_id IS NOT DISTINCT FROM base.ride_type_id AND o.status = $4
                  AND lower(o.during) = (base.local + make_interval(weeks => n)) AT TIME ZONE base.tz
                ORDER BY (o.arena_id = base.arena_id) DESC, o.id LIMIT 1) m ON true
            ORDER BY n`,
          [b.occurrenceId, b.weeks, customer, OCCURRENCE_STATUS.PUBLISHED],
        )
      ).rows as { date: string; occurrenceId: string | null; startsAt: Date | null }[];
      if (!weeks.length) throw new NotFoundException('Class not found.');

      const dates: SeriesDate[] = [];
      let room: number | undefined; // unpaid dates this family may still take, when paying at each session
      for (const w of weeks) {
        if (!w.occurrenceId) {
          dates.push({ ...w, state: 'no_session', reasons: [{ code: 'NO_SESSION', message: 'Nothing is scheduled at this time.' }] });
          continue;
        }
        const row = (await lockOccurrence(c, w.occurrenceId))!;
        const occ = toOccurrence(row) as typeof row;
        occ.branchId = row.branchId;
        const policy = await loadPolicy(c, occ.branchId);
        const ev = await evaluate(c, { occ, riderId: b.riderId, payWith: b.payWith, packageId: b.packageId, now, policy, ownedBy: customer ? user.id : undefined });
        if (ev.kind === 'no_rider') throw new NotFoundException('Rider not found.');
        if (ev.kind === 'wrong_branch') {
          dates.push({ ...w, state: 'blocked', reasons: [{ code: 'RIDER_WRONG_BRANCH', message: 'This rider belongs to a different branch.' }] });
          continue;
        }
        const review = customer && ev.reasons.length > 0 && (await canWaitForReview(c, b.riderId, ev.reasons));
        if (ev.reasons.length && !review) {
          dates.push({ ...w, state: 'blocked', reasons: ev.reasons });
          continue;
        }
        const full = place(occ, ev.inClass, b.payWith, now, policy) === 'waitlisted' || ev.offered >= spotsLeft(occ, ev.inClass, now, policy);
        if (customer && b.payAtSession && !full) {
          room ??= await unpaidRoom(c, user.id, policy.maxUnpaidSessions);
          if (room < 1) {
            dates.push({ ...w, state: 'blocked', reasons: [limitReason(policy.maxUnpaidSessions)] });
            continue;
          }
          room -= 1;
        }
        // A rider still in review cannot join a waitlist.
        if (review && full) dates.push({ ...w, state: 'blocked', reasons: ev.reasons });
        else dates.push({ ...w, state: full ? 'full' : 'available', reasons: review ? [{ code: 'IN_REVIEW', message: 'Held until the club approves the rider.' }] : [] });
      }
      return { dates };
    });
  }

  /** Books each chosen date. A date that cannot be booked is reported and the others still go through. A full date joins the waitlist. */
  async create(body: unknown, user: AuthUser) {
    const { occurrenceIds, ...rest } = parse(SeriesCreate, body);
    const seriesId = randomUUID();
    const results: ({ occurrenceId: string; status: string } & Record<string, unknown>)[] = [];
    for (const occurrenceId of occurrenceIds) {
      try {
        results.push({ occurrenceId, ...(await this.bookings.create({ occurrenceId, ...rest }, user, seriesId)) });
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        const r = e.getResponse() as string | { message?: string; problems?: unknown[] };
        const message = typeof r === 'string' ? r : (r.message ?? e.message);
        results.push({ occurrenceId, status: 'failed', message, problems: typeof r === 'string' ? [] : (r.problems ?? []) });
      }
    }
    await this.db.scoped({ branchIds: user.branchIds, role: user.role }, (c) => c.query(`UPDATE bookings SET weekly = true WHERE series_id = $1`, [seriesId]));
    return { seriesId, results, booked: results.filter((r) => r.status !== 'failed' && r.status !== 'waitlisted').length };
  }
}
