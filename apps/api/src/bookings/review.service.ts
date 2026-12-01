import { isFreeTrial } from '@trot/domain';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { loadPolicy } from '../common/policy.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, BOOKING_STATUS, CANCEL_CAUSE, ENTITY, LEDGER_REASON, LIMITS, OCCURRENCE_STATUS, PAY_WITH, PG_ERROR } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { queueForRider } from '../notifications/outbox.ts';
import { ensureBookingInvoice } from '../payments/invoices.ts';
import { pgErrorCode } from '../common/errors.ts';
import { IdParam, ReviewDecision, ReviewQuery } from './bookings.schemas.ts';
import { checkPackage, evaluate, lockOccurrence, promoteWaitlist, toOccurrence } from './core.ts';
import { reviewDeadline } from './review.ts';
import { cannotBook } from './bookings.service.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });

/** The front desk's list of places held while a rider's papers are checked, and the decision on each. */
@Injectable()
export class ReviewService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const branchId = branchFor(parse(ReviewQuery, query).branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => ({
      reviews: (
        await c.query(
          `SELECT b.id, b.number, b.rider_id AS "riderId", r.full_name AS "riderName", r.status::text AS "riderStatus", o.title, lower(o.during) AS "startsAt",
                  b.pay_with AS "payWith", b.created_at AS "createdAt", b.hold_expires_at AS "decideBy"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.branch_id = $1 AND b.in_review AND b.status = $2 AND b.hold_expires_at > now()
            ORDER BY b.hold_expires_at, b.id LIMIT $3`,
          [branchId, BOOKING_STATUS.PENDING_OFFICE_PAYMENT, LIMITS.bookingsListLimit],
        )
      ).rows,
    }));
  }

  async decide(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const d = parse(ReviewDecision, body);
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const pre = (await c.query(`SELECT occurrence_id AS "occurrenceId" FROM bookings WHERE id = $1`, [id])).rows[0];
        if (!pre) throw new NotFoundException('Booking not found.');
        const row = (await lockOccurrence(c, pre.occurrenceId))!;
        const occ = toOccurrence(row) as ReturnType<typeof toOccurrence> & { branchId: string; priceMinor: number };
        occ.branchId = row.branchId;
        const b = (
          await c.query(
            `SELECT id, rider_id AS "riderId", status, pay_with AS "payWith", rider_package_id AS "packageId", pay_at_session AS "payAtSession",
                    (in_review AND status = $2 AND hold_expires_at > now()) AS waiting FROM bookings WHERE id = $1 FOR UPDATE`,
            [id, BOOKING_STATUS.PENDING_OFFICE_PAYMENT],
          )
        ).rows[0];
        if (!b.waiting) throw new ConflictException(problem('This booking is not waiting for review.', 'NOT_IN_REVIEW'));
        const now = Date.now();
        const policy = await loadPolicy(c, occ.branchId);

        if (d.decision === 'reject') {
          await c.query(`UPDATE bookings SET status = $2, in_review = false, cancelled_at = now(), cancel_cause = $3, consumed_class = false, review_note = $4 WHERE id = $1`, [id, BOOKING_STATUS.CANCELLED, CANCEL_CAUSE.CLUB, d.reason]);
          await queueForRider(c, b.riderId, { event: 'booking.review_rejected', branchId: occ.branchId, occurrenceId: occ.id, dedupeKey: `booking:${id}:rejected`, data: { reason: d.reason ?? '' } });
          await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_REVIEW_REJECT, ENTITY.BOOKING, id, { reason: d.reason });
          await promoteWaitlist(c, occ, now, policy, user);
          return { id, status: BOOKING_STATUS.CANCELLED as string };
        }

        if (occ.status !== OCCURRENCE_STATUS.PUBLISHED || occ.startsAt <= now) throw new ConflictException(problem('This session is no longer open.', 'NOT_IN_REVIEW'));
        // Approving does not skip any check: the documents must be verified and the rider active by now.
        const ev = await evaluate(c, { occ, riderId: b.riderId, payWith: PAY_WITH.OFFICE, now, policy, ignoreBookingId: id });
        if (ev.kind !== 'checked') throw new NotFoundException('Rider not found.');
        if (ev.reasons.length) throw cannotBook(ev.reasons);

        const withPackage = b.payWith === PAY_WITH.PACKAGE;
        if (withPackage) {
          await c.query(`SELECT 1 FROM rider_packages WHERE id = $1 FOR UPDATE`, [b.packageId]);
          const pk = await checkPackage(c, b.packageId, b.riderId, occ);
          if (pk.problems.length) throw cannotBook(pk.problems);
          await c.query(`INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key, booking_id, by_account) VALUES ($1,-1,$2,$3,$4,$5)`, [b.packageId, LEDGER_REASON.USE, `use:${id}`, id, user.id]);
        }
        const settled = withPackage || isFreeTrial(occ); // nothing left to pay
        const status = settled ? BOOKING_STATUS.CONFIRMED : BOOKING_STATUS.PENDING_OFFICE_PAYMENT;
        // The family is not at the desk, so the place is kept for a day to pay (or to the session, if they chose that).
        const hold = settled ? null : new Date(b.payAtSession ? occ.endsAt : reviewDeadline(now, occ.startsAt)).toISOString();
        await c.query(`UPDATE bookings SET status = $2, in_review = false, hold_expires_at = $3 WHERE id = $1`, [id, status, hold]);
        if (!withPackage) await ensureBookingInvoice(c, id, user.id);
        await queueForRider(c, b.riderId, {
          event: settled ? 'booking.confirmed' : 'booking.approved', branchId: occ.branchId, occurrenceId: occ.id,
          dedupeKey: `booking:${id}:approved`, data: { amountMinor: occ.priceMinor, payBy: hold, payAtSession: b.payAtSession },
        });
        await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_REVIEW_APPROVE, ENTITY.BOOKING, id, {});
        return { id, status: status as string };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.CHECK_VIOLATION) throw cannotBook([{ code: 'NO_PACKAGE_BALANCE', message: 'No classes left in the package.' }]);
      throw e;
    }
  }
}
