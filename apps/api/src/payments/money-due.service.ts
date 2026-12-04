import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/decorators.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import { AUDIT, BOOKING_STATUS, ENTITY, LIMITS } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { dueSql, paidSql, receiptOfSql } from './installments.ts';
import { IdParam } from './payments.schemas.ts';

const Query = z.object({ branchId: uuid.optional() });
const NoRefund = z.object({ reason: z.string().trim().min(1, 'a reason is required').max(LIMITS.reasonMax) });

/** Money already given back, or kept as credit, against any receipt of a booking. */
const RETURNED = `coalesce((SELECT sum(f.amount_minor) FROM financial_adjustments f JOIN receipts x ON x.id = f.receipt_id
                             WHERE ${receiptOfSql('x', 'b')} AND f.kind IN ('refund', 'credit')), 0)::int`;
const PAID = `(SELECT sum(x.amount_minor)::int FROM receipts x WHERE ${receiptOfSql('x', 'b')})`;

/** What the desk still has to collect, and what it may have to give back. */
@Injectable()
export class MoneyDueService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async list(query: unknown, user: AuthUser) {
    const branchId = branchFor(parse(Query, query).branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      // Owed: a place held for payment, or a rider let in or marked absent whose invoice is still open.
      const unpaid = (
        await c.query(
          `SELECT b.id AS "bookingId", b.rider_id AS "riderId", r.full_name AS "riderName", o.title, lower(o.during) AS "startsAt", o.price_minor AS "priceMinor",
                  b.status, b.pay_at_session AS "payAtSession", b.hold_expires_at AS "holdExpiresAt", b.series_id AS "seriesId"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.branch_id = $1 AND b.pay_with = 'office' AND NOT b.in_review AND o.price_minor > 0
              AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.for_booking_id = b.id)
              AND ((b.status = $2 AND b.hold_expires_at > now())
                   OR (b.status IN ('confirmed', 'checked_in', 'completed', 'no_show')
                       AND EXISTS (SELECT 1 FROM invoices i WHERE i.booking_id = b.id AND i.status = 'issued')))
            ORDER BY lower(o.during), b.id LIMIT $3`,
          [branchId, BOOKING_STATUS.PENDING_OFFICE_PAYMENT, LIMITS.moneyDueListLimit],
        )
      ).rows as { priceMinor: number }[];
      // To decide: cancelled, but money taken that was neither returned nor deliberately kept.
      const refunds = (
        await c.query(
          `SELECT b.id AS "bookingId", r.full_name AS "riderName", o.title, lower(o.during) AS "startsAt", b.cancelled_at AS "cancelledAt", b.cancel_cause AS "cause",
                  coalesce(b.consumed_class, false) AS "late", ${PAID} AS "paidMinor", ${RETURNED} AS "returnedMinor", ${PAID} - ${RETURNED} AS "dueMinor",
                  (SELECT x.id FROM receipts x WHERE ${receiptOfSql('x', 'b')} ORDER BY x.issued_at DESC LIMIT 1) AS "receiptId",
                  (SELECT x.number FROM receipts x WHERE ${receiptOfSql('x', 'b')} ORDER BY x.issued_at DESC LIMIT 1) AS "receiptNumber"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.branch_id = $1 AND b.status = $2 AND b.no_refund_reason IS NULL AND ${PAID} > ${RETURNED}
            ORDER BY b.cancelled_at DESC, b.id LIMIT $3`,
          [branchId, BOOKING_STATUS.CANCELLED, LIMITS.moneyDueListLimit],
        )
      ).rows as { dueMinor: number }[];
      // Packages being paid in parts.
      const packages = (
        await c.query(
          `SELECT rp.id AS "packageId", r.full_name AS "riderName", pt.name, rp.total_minor AS "totalMinor", ${paidSql('rp.id')} AS "paidMinor", ${dueSql('rp')} AS "dueMinor"
             FROM rider_packages rp JOIN riders r ON r.id = rp.rider_id JOIN package_types pt ON pt.id = rp.package_type_id
            WHERE r.branch_id = $1 AND rp.status IN ('active', 'frozen') AND ${dueSql('rp')} > 0
            ORDER BY rp.purchased_at, rp.id LIMIT $2`,
          [branchId, LIMITS.moneyDueListLimit],
        )
      ).rows as { dueMinor: number }[];
      return {
        packages, packagesMinor: packages.reduce((n, x) => n + x.dueMinor, 0),
        unpaid, unpaidMinor: unpaid.reduce((n, x) => n + x.priceMinor, 0),
        refunds, refundMinor: refunds.reduce((n, x) => n + x.dueMinor, 0),
      };
    });
  }

  /** Records that nothing will be returned, and why. */
  async noRefund(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { reason } = parse(NoRefund, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const b = (await c.query(`SELECT b.branch_id AS "branchId", b.status, b.no_refund_reason AS "noRefund", ${PAID} AS "paidMinor" FROM bookings b WHERE b.id = $1 FOR UPDATE`, [id])).rows[0];
      if (!b) throw new NotFoundException('Booking not found.');
      if (b.status !== BOOKING_STATUS.CANCELLED || !b.paidMinor || b.noRefund) {
        throw new ConflictException({ message: 'There is no refund to decide on this booking.', problems: [{ code: 'NO_REFUND_DUE', message: 'There is no refund to decide on this booking.' }] });
      }
      await c.query(`UPDATE bookings SET no_refund_reason = $2 WHERE id = $1`, [id, reason]);
      await writeAudit(c, user, b.branchId, AUDIT.BOOKING_NO_REFUND, ENTITY.BOOKING, id, { reason });
      return { id };
    });
  }
}
