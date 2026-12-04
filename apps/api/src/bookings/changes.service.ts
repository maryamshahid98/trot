import { ConflictException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { MS, spotsLeft } from '@trot/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { OWNS_RIDER, writeAudit } from '../common/audit.ts';
import { loadPolicy } from '../common/policy.ts';
import { epochMs } from '../common/sql.ts';
import type { Tx } from '../common/sql.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, BOOKING_STATUS, ENTITY, OCCURRENCE_STATUS, PAY_WITH, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { AssignmentsService } from '../horses/assignments.service.ts';
import { queueForRider } from '../notifications/outbox.ts';
import { CancelBooking, IdParam, Reschedule, SeriesParam } from './bookings.schemas.ts';
import { BookingsService } from './bookings.service.ts';
import { checkPackage, evaluate, expireStaleHolds, lockOccurrence, policyFor, promoteWaitlist, toOccurrence } from './core.ts';

const SCOPE_ALL = 'all';
const MOVABLE: string[] = [BOOKING_STATUS.PENDING_OFFICE_PAYMENT, BOOKING_STATUS.CONFIRMED];
const reason = (code: string, message: string) => ({ code, message });
type Reason = ReturnType<typeof reason>;

interface Target { id: string; startsAt: Date }

/** One date of a move: where the booking is now, where it would go, and why it cannot if it cannot. */
export interface Move { bookingId: string; fromStartsAt: Date; occurrenceId: string | null; toStartsAt: Date | null; ok: boolean; reasons: Reason[] }

/** Changes to bookings already made: cancelling or moving one date or all the coming ones, and looking at a weekly set. */
@Injectable()
export class ChangesService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(BookingsService) private readonly bookings: BookingsService,
    @Inject(AssignmentsService) private readonly horses: AssignmentsService,
  ) {}

  /** The booking asked about and, for "all", every coming date made with it. Only ones the caller may see. */
  private async targets(c: Tx, id: string, scope: string, user: AuthUser): Promise<Target[]> {
    const customer = user.role === ROLE.CUSTOMER;
    const first = (
      await c.query(
        `SELECT b.id, b.series_id AS "seriesId", lower(o.during) AS "startsAt" FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
          WHERE b.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})`,
        [id, customer, user.id],
      )
    ).rows[0] as (Target & { seriesId: string | null }) | undefined;
    if (!first) throw new NotFoundException('Booking not found.');
    if (scope !== SCOPE_ALL || !first.seriesId) return [first];
    return (
      await c.query(
        `SELECT b.id, lower(o.during) AS "startsAt" FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
          WHERE b.series_id = $1 AND b.status = ANY($2::booking_status[]) AND lower(o.during) > now()
            AND (b.status <> $3 OR b.hold_expires_at > now())
          ORDER BY lower(o.during)`,
        [first.seriesId, MOVABLE, BOOKING_STATUS.PENDING_OFFICE_PAYMENT],
      )
    ).rows as Target[];
  }

  /** Cancels one date, or all the coming dates of a weekly booking. Each date follows the ordinary cancellation rules. */
  async cancel(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { scope, cause } = parse(CancelBooking, body);
    if (scope !== SCOPE_ALL) return this.bookings.cancel(id, { cause }, user);
    const list = await this.db.scoped({ branchIds: user.branchIds, role: user.role }, (c) => this.targets(c, id, scope, user));
    const results: ({ bookingId: string; startsAt: Date; status: string } & Record<string, unknown>)[] = [];
    for (const t of list) {
      try {
        const { id: _id, ...done } = await this.bookings.cancel(t.id, { cause }, user);
        results.push({ bookingId: t.id, startsAt: t.startsAt, ...done });
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        results.push({ bookingId: t.id, startsAt: t.startsAt, status: 'failed', reason: e.message });
      }
    }
    return { results, cancelled: results.filter((r) => r.status === BOOKING_STATUS.CANCELLED).length };
  }

  /** Checks one move, and makes it when `apply` is set. Runs inside the caller's transaction. */
  private async move(c: Tx, bookingId: string, targetId: string, user: AuthUser, apply: boolean): Promise<Reason[]> {
    const customer = user.role === ROLE.CUSTOMER;
    const pre = (await c.query(`SELECT occurrence_id AS "occurrenceId" FROM bookings WHERE id = $1`, [bookingId])).rows[0];
    if (!pre) throw new NotFoundException('Booking not found.');
    if (pre.occurrenceId === targetId) return [reason('SAME_SESSION', 'The booking is already on this date.')];
    // Two classes are locked in id order, so two moves in opposite directions never wait on each other.
    const locked = new Map<string, Awaited<ReturnType<typeof lockOccurrence>>>();
    for (const id of [pre.occurrenceId as string, targetId].sort()) locked.set(id, await lockOccurrence(c, id));
    const from = locked.get(pre.occurrenceId)!;
    const to = locked.get(targetId);
    const b = (
      await c.query(
        `SELECT b.id, b.status, b.rider_id AS "riderId", b.pay_with AS "payWith", b.rider_package_id AS "packageId", b.pay_at_session AS "payAtSession", b.in_review AS "inReview", b.occurrence_id AS "occurrenceId",
                ${epochMs('b.hold_expires_at')} AS "holdExpiresAt" FROM bookings b WHERE b.id = $1 FOR UPDATE`,
        [bookingId],
      )
    ).rows[0];
    const now = Date.now();
    if (!to || (customer && to.status !== OCCURRENCE_STATUS.PUBLISHED)) return [reason('NO_SESSION', 'That date is not open for booking.')];
    if (b.inReview) return [reason('CANNOT_MOVE', 'This booking is still in review. Cancel it and book the new date, or wait for approval.')];
    if (b.occurrenceId !== pre.occurrenceId || !MOVABLE.includes(b.status) || (b.holdExpiresAt && Number(b.holdExpiresAt) <= now)) return [reason('CANNOT_MOVE', 'Only an upcoming booking can be moved.')];

    const was = toOccurrence(from);
    const occ = toOccurrence(to) as ReturnType<typeof toOccurrence> & { branchId: string };
    occ.branchId = to.branchId;
    const policy = await loadPolicy(c, occ.branchId);
    if (was.startsAt <= now) return [reason('ALREADY_STARTED', 'This date has already started.')];
    if (customer && now > was.startsAt - policyFor(policy, from).freeCancelHoursBefore * MS.hour) return [reason('TOO_LATE', 'It is too late to move this date online. Please ask the club.')];
    if (occ.status !== OCCURRENCE_STATUS.PUBLISHED || occ.startsAt <= now) return [reason('NO_SESSION', 'That date is not open for booking.')];
    const kind = (o: object) => o as { title: string; format: string; rideTypeId: string | null; priceMinor: number };
    const [a, z] = [(await c.query(`SELECT title FROM occurrences WHERE id = $1`, [from.id])).rows[0].title, (await c.query(`SELECT title FROM occurrences WHERE id = $1`, [to.id])).rows[0].title];
    if (from.branchId !== to.branchId || a !== z || kind(from).format !== kind(to).format || kind(from).rideTypeId !== kind(to).rideTypeId) return [reason('DIFFERENT_SESSION', 'A booking can only move to the same class or ride on another date or time.')];
    if (kind(from).priceMinor !== kind(to).priceMinor) return [reason('PRICE_DIFFERS', 'The price is different on that date. Cancel and book again, or ask the club.')];

    await expireStaleHolds(c, occ.id, occ.branchId, now);
    // A date in an open slot needs a horse for this rider before its rules are read. It is given back if nothing is moved.
    await this.horses.reserveFor(c, occ.id, b.riderId, user);
    occ.capacity = (await lockOccurrence(c, occ.id))!.capacity;
    // The booking being moved must not count against itself.
    const ev = await evaluate(c, { occ, riderId: b.riderId, payWith: PAY_WITH.OFFICE, now, policy, ignoreBookingId: bookingId });
    if (ev.kind !== 'checked') return [reason('RIDER_WRONG_BRANCH', 'This rider belongs to a different branch.')];
    const problems: Reason[] = [...ev.reasons];
    // The class was already taken from the package, so only the package's other rules matter here.
    if (b.payWith === PAY_WITH.PACKAGE) problems.push(...(await checkPackage(c, b.packageId, b.riderId, occ)).problems);
    if (spotsLeft(occ, ev.inClass, now, policy) - ev.offered <= 0) problems.push(reason('CLASS_FULL', 'That date is full.'));
    if (problems.length || !apply) {
      await this.horses.releaseSpare(c, occ.id);
      return problems;
    }

    const hold = b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? new Date(b.payAtSession ? occ.endsAt : Number(b.holdExpiresAt)).toISOString() : null;
    // A horse put aside for this rider on the old date is free again.
    await c.query(`DELETE FROM horse_assignments WHERE occurrence_id = $1 AND rider_id = $2`, [from.id, b.riderId]);
    await c.query(`UPDATE bookings SET occurrence_id = $2, hold_expires_at = $3 WHERE id = $1`, [bookingId, occ.id, hold]);
    await this.horses.releaseSpare(c, occ.id);
    await this.horses.releaseSpare(c, from.id);
    await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_RESCHEDULE, ENTITY.BOOKING, bookingId, { from: from.id, to: occ.id });
    await queueForRider(c, b.riderId, { event: 'class.changed', branchId: occ.branchId, occurrenceId: occ.id, dedupeKey: `booking:${bookingId}:moved:${occ.id}:${now}`, data: {} });
    await promoteWaitlist(c, { ...was, branchId: from.branchId }, now, policy, user);
    return [];
  }

  /**
   * Works out, and with `apply` makes, a move. For "all", every coming date moves by the same number of days and to the
   * same time of day as the chosen one. A date that cannot move stays where it is and says why.
   */
  async reschedule(rawId: string, body: unknown, user: AuthUser, apply: boolean) {
    const { id } = parse(IdParam, { id: rawId });
    const { occurrenceId, scope } = parse(Reschedule, body);
    const scoped = { branchIds: user.branchIds, role: user.role };
    const plan = await this.db.scoped(scoped, async (c) => {
      const list = await this.targets(c, id, scope, user);
      const rows = (
        await c.query(
          `WITH anchor AS (
             SELECT (lower(n.during) AT TIME ZONE br.time_zone) - (lower(o.during) AT TIME ZONE br.time_zone) AS shift, br.time_zone AS tz, n.title, n.branch_id
               FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id JOIN occurrences n ON n.id = $2 JOIN branches br ON br.id = n.branch_id WHERE b.id = $1)
           SELECT b.id AS "bookingId", lower(o.during) AS "fromStartsAt", m.id AS "occurrenceId", m."toStartsAt"
             FROM anchor CROSS JOIN bookings b JOIN occurrences o ON o.id = b.occurrence_id
             LEFT JOIN LATERAL (
               SELECT x.id, lower(x.during) AS "toStartsAt" FROM occurrences x
                WHERE x.branch_id = anchor.branch_id AND x.title = anchor.title AND x.status = $4
                  AND lower(x.during) = ((lower(o.during) AT TIME ZONE anchor.tz) + anchor.shift) AT TIME ZONE anchor.tz
                ORDER BY (x.id = $2) DESC, (x.arena_id = o.arena_id) DESC, x.id LIMIT 1) m ON true
            WHERE b.id = ANY($3::uuid[]) ORDER BY lower(o.during)`,
          [list.some((t) => t.id === id) ? id : (list[0]?.id ?? id), occurrenceId, list.map((t) => t.id), OCCURRENCE_STATUS.PUBLISHED],
        )
      ).rows as { bookingId: string; fromStartsAt: Date; occurrenceId: string | null; toStartsAt: Date | null }[];
      if (!rows.length) throw new NotFoundException('There is no upcoming date to move.');
      // The chosen date itself always goes exactly where it was told to.
      return rows.map((r) => (r.bookingId === id ? { ...r, occurrenceId } : r));
    });

    // Moving later: start with the last date, so a date never lands on one this same rider has not yet left.
    const later = plan.some((p) => p.toStartsAt && p.toStartsAt > p.fromStartsAt);
    const moves: Move[] = [];
    for (const p of later ? [...plan].reverse() : plan) {
      if (!p.occurrenceId) {
        moves.push({ ...p, ok: false, reasons: [reason('NO_SESSION', 'Nothing is scheduled at that time.')] });
        continue;
      }
      try {
        const reasons = await this.db.scoped(scoped, (c) => this.move(c, p.bookingId, p.occurrenceId!, user, apply));
        moves.push({ ...p, ok: reasons.length === 0, reasons });
      } catch (e: unknown) {
        const code = (e as { code?: string }).code;
        const refused = code === '23505' ? reason('DUPLICATE_BOOKING', 'This rider already has a booking on that date.')
          : code === 'TR001' ? reason('SLOT_FULL', 'That slot is full.')
          : code === 'TR002' || e instanceof UnprocessableEntityException ? reason('NO_HORSE_FREE', 'No suitable horse is free at that time.') : null;
        if (!refused) throw e;
        moves.push({ ...p, ok: false, reasons: [refused] });
      }
    }
    moves.sort((x, y) => x.fromStartsAt.getTime() - y.fromStartsAt.getTime());
    if (apply && !moves.some((m) => m.ok)) throw new ConflictException({ message: 'Nothing was moved.', problems: moves.flatMap((m) => m.reasons) });
    return { moves, moved: apply ? moves.filter((m) => m.ok).length : 0 };
  }

  /** Every date of a weekly booking, with what is paid and what is still owed. */
  async series(rawId: string, user: AuthUser) {
    const { seriesId } = parse(SeriesParam, { seriesId: rawId });
    const customer = user.role === ROLE.CUSTOMER;
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT b.id, b.status, b.pay_with AS "payWith", b.pay_at_session AS "payAtSession", b.in_review AS "inReview", b.hold_expires_at AS "holdExpiresAt", o.price_minor AS "priceMinor",
                  o.title, lower(o.during) AS "startsAt", r.full_name AS "riderName",
                  (SELECT x.number FROM receipts x WHERE x.for_booking_id = b.id ORDER BY x.issued_at DESC LIMIT 1) AS "receiptNumber",
                  CASE WHEN b.in_review OR b.status = 'cancelled' OR b.pay_with <> 'office' OR EXISTS (SELECT 1 FROM receipts x WHERE x.for_booking_id = b.id)
                         OR (b.status = 'pending_office_payment' AND b.hold_expires_at <= now()) THEN 0 ELSE o.price_minor END AS "dueMinor"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.series_id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')}) ORDER BY lower(o.during)`,
          [seriesId, customer, user.id],
        )
      ).rows as ({ dueMinor: number } & Record<string, unknown>)[];
      if (!rows.length) throw new NotFoundException('Booking not found.');
      return { bookings: rows, dueMinor: rows.reduce((n, r) => n + r.dueMinor, 0) };
    });
  }
}
