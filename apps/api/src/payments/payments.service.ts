import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { singleRideSql, voidPackageInvoice } from './installments.ts';
import { canConfirmUnpaid } from '@trot/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { lockOccurrence } from '../bookings/core.ts';
import { OWNS_RIDER, writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { loadPolicy } from '../common/policy.ts';
import { parse } from '../common/validate.ts';
import { ADJUSTMENT_KIND, AUDIT, BOOKING_STATUS, ENTITY, PAYMENT_PROBLEM, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { queueForRider } from '../notifications/outbox.ts';
import { ConfirmUnpaid, CreateAdjustment, IdParam, ListReceipts, RecordPayment } from './payments.schemas.ts';
import { ensureBookingInvoice, issueCreditNote, markInvoicePaid } from './invoices.ts';
import { issueReceipt } from './receipts.ts';
import type { Row, Tx } from '../common/sql.ts';

const problem = (message: string, code: string, extra: object = {}) => ({ message, problems: [{ code, message }], ...extra });
const RECEIPT_COLS = `r.id, r.number, r.amount_minor AS "amountMinor", r.vat_minor AS "vatMinor", r.method, r.issued_at AS "issuedAt",
  r.rider_id AS "riderId", rd.full_name AS "riderName", r.for_booking_id AS "forBookingId", r.for_rider_package_id AS "forPackageId", coalesce((SELECT rp.number FROM rider_packages rp WHERE rp.id = r.for_rider_package_id), (SELECT bk.ride_number FROM bookings bk WHERE bk.id = r.for_booking_id)) AS "packageNumber", r.issued_by AS "issuedBy", r.terminal_ref AS "terminalRef"`;

@Injectable()
export class PaymentsService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /** Loads a booking and locks its class first, the same order every other booking action uses. */
  private async lockBooking(c: Tx, id: string) {
    const pre = (await c.query(`SELECT occurrence_id AS "occurrenceId" FROM bookings WHERE id = $1`, [id])).rows[0];
    if (!pre) throw new NotFoundException('Booking not found.');
    const occ = (await lockOccurrence(c, pre.occurrenceId))!;
    const b = (
      await c.query(
        `SELECT id, branch_id AS "branchId", rider_id AS "riderId", status, hold_expires_at AS "holdExpiresAt", in_review AS "inReview", occurrence_id AS "occurrenceId" FROM bookings WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    return { b, occ };
  }

  private mustBePending(b: Row, now: number) {
    if (b.status === BOOKING_STATUS.CONFIRMED || b.status === BOOKING_STATUS.CHECKED_IN || b.status === BOOKING_STATUS.COMPLETED) {
      return problem('This booking is already paid.', PAYMENT_PROBLEM.ALREADY_PAID);
    }
    if (b.inReview && b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT) return problem('Approve this booking before taking payment.', PAYMENT_PROBLEM.NOT_PENDING_PAYMENT);
    if (b.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT) return problem('This booking is not waiting for payment.', PAYMENT_PROBLEM.NOT_PENDING_PAYMENT);
    if (b.holdExpiresAt && Date.parse(b.holdExpiresAt) <= now) return problem('The hold on this place has run out. Book again.', PAYMENT_PROBLEM.HOLD_EXPIRED);
    return null;
  }

  /** The rider paid at the desk: record the payment, issue the receipt, confirm the booking. */
  async recordPayment(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(RecordPayment, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, (c) => this.take(c, id, b, user));
  }

  /** One payment for every date of a weekly booking that is still owed: all are recorded, each with its receipt, or none. */
  async recordSeriesPayment(rawId: string, body: unknown, user: AuthUser) {
    const { id: seriesId } = parse(IdParam, { id: rawId });
    const b = parse(RecordPayment, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const owed = (
        await c.query(
          `SELECT b.id, o.price_minor AS "priceMinor" FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.series_id = $1 AND b.pay_with = 'office' AND NOT b.in_review AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.for_booking_id = b.id)
              AND ((b.status = $2 AND b.hold_expires_at > now()) OR (b.status IN ('confirmed','checked_in','completed','no_show')
                   AND EXISTS (SELECT 1 FROM invoices i WHERE i.booking_id = b.id AND i.status = 'issued')))
            ORDER BY lower(o.during), b.id`,
          [seriesId, BOOKING_STATUS.PENDING_OFFICE_PAYMENT],
        )
      ).rows as { id: string; priceMinor: number }[];
      if (!owed.length) throw new ConflictException(problem('Nothing is owed on this booking.', PAYMENT_PROBLEM.NOT_PENDING_PAYMENT));
      const total = owed.reduce((n, x) => n + x.priceMinor, 0);
      if (b.amountMinor !== total) throw new UnprocessableEntityException(problem(`The total is ${(total / 100).toFixed(2)}. Enter that amount.`, PAYMENT_PROBLEM.AMOUNT_MISMATCH));
      const payments: Awaited<ReturnType<PaymentsService['take']>>[] = [];
      for (const x of owed) payments.push(await this.take(c, x.id, { ...b, amountMinor: x.priceMinor }, user));
      return { totalMinor: total, payments };
    });
  }

  private async take(c: Tx, id: string, b: ReturnType<typeof RecordPayment.parse>, user: AuthUser) {
    const { b: booking, occ } = await this.lockBooking(c, id);
    // A rider let in before paying (confirm unpaid) still has an open invoice, and can pay it at any time afterwards.
    const owes =
      booking.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT && booking.status !== BOOKING_STATUS.CANCELLED &&
      ((await c.query(`SELECT 1 FROM invoices i WHERE i.booking_id = $1 AND i.status = 'issued' AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.for_booking_id = $1)`, [id])).rowCount ?? 0) > 0;
    const bad = owes ? null : this.mustBePending(booking, Date.now());
    if (bad) throw new ConflictException(bad);
    const price = occ.priceMinor as number;
    if (b.amountMinor !== price) throw new UnprocessableEntityException(problem(`The price is ${(price / 100).toFixed(2)}. Enter that amount.`, PAYMENT_PROBLEM.AMOUNT_MISMATCH));
    // A free class has nothing to receipt.
    const receipt = price > 0 ? await issueReceipt(c, { branchId: booking.branchId, riderId: booking.riderId, amountMinor: price, method: b.method, terminalRef: b.terminalRef, bookingId: id, userId: user.id }) : null;
    const status = owes ? (booking.status as string) : BOOKING_STATUS.CONFIRMED;
    await c.query(`UPDATE bookings SET status = $2, hold_expires_at = NULL WHERE id = $1`, [id, status]);
    if (receipt) {
      const invoice = await ensureBookingInvoice(c, id, user.id);
      if (invoice) await markInvoicePaid(c, invoice.id, receipt.id);
    }
    await queueForRider(c, booking.riderId, {
      event: receipt ? 'payment.received' : 'booking.confirmed', branchId: booking.branchId, occurrenceId: booking.occurrenceId,
      dedupeKey: `booking:${id}:paid`, data: { receiptNumber: receipt?.number ?? null, amountMinor: price },
    });
    await writeAudit(c, user, booking.branchId, AUDIT.PAYMENT_RECORD, ENTITY.BOOKING, id, { amountMinor: price, method: b.method, receipt: receipt?.number ?? null });
    return { id, status, receipt };
  }

  /** A manager lets a rider ride before paying (OD-14). It is recorded with a reason, so unpaid classes can be chased. */
  async confirmUnpaid(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { reason } = parse(ConfirmUnpaid, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const { b: booking } = await this.lockBooking(c, id);
      if (!canConfirmUnpaid(user.role as 'reception' | 'manager' | 'owner', await loadPolicy(c, booking.branchId))) {
        throw new ForbiddenException(problem('Only a manager can confirm an unpaid booking, and only where the club allows it.', PAYMENT_PROBLEM.UNPAID_NOT_ALLOWED));
      }
      const bad = this.mustBePending(booking, Date.now());
      if (bad) throw new ConflictException(bad);
      await c.query(`UPDATE bookings SET status = $2, hold_expires_at = NULL WHERE id = $1`, [id, BOOKING_STATUS.CONFIRMED]);
      await writeAudit(c, user, booking.branchId, AUDIT.BOOKING_CONFIRM_UNPAID, ENTITY.BOOKING, id, { reason });
      return { id, status: BOOKING_STATUS.CONFIRMED, paid: false };
    });
  }

  async listReceipts(query: unknown, user: AuthUser) {
    const q = parse(ListReceipts, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT ${RECEIPT_COLS}, count(*) OVER ()::int AS total FROM receipts r LEFT JOIN riders rd ON rd.id = r.rider_id
            WHERE r.branch_id = $1 AND ($2::uuid IS NULL OR r.rider_id = $2) AND ($3::text IS NULL OR r.method = $3)
              AND ($4::timestamptz IS NULL OR r.issued_at >= $4) AND ($5::timestamptz IS NULL OR r.issued_at < $5)
            ORDER BY r.issued_at DESC, r.id LIMIT $6 OFFSET $7`,
          [branchId, q.riderId ?? null, q.method ?? null, q.from ?? null, q.to ?? null, q.limit, q.offset],
        )
      ).rows;
      return { total: rows[0]?.total ?? 0, receipts: rows.map(({ total: _total, ...r }) => r) };
    });
  }

  async mine(user: AuthUser) {
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => ({
      receipts: (
        await c.query(`SELECT ${RECEIPT_COLS} FROM receipts r JOIN riders rd ON rd.id = r.rider_id WHERE ${OWNS_RIDER('rd', '$1')} ORDER BY r.issued_at DESC LIMIT 200`, [user.id])
      ).rows,
    }));
  }

  async getReceipt(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = (
        await c.query(`SELECT ${RECEIPT_COLS} FROM receipts r LEFT JOIN riders rd ON rd.id = r.rider_id WHERE r.id = $1 AND ($2::boolean = false OR (rd.id IS NOT NULL AND ${OWNS_RIDER('rd', '$3')}))`, [id, user.role === ROLE.CUSTOMER, user.id])
      ).rows[0];
      if (!r) throw new NotFoundException('Receipt not found.');
      const adjustments =
        user.role === ROLE.CUSTOMER
          ? []
          : (await c.query(`SELECT f.id, f.kind, f.amount_minor AS "amountMinor", f.reason, f.requested_by AS "requestedBy", coalesce(f.approved_by, a.approved_by) AS "approvedBy", f.created_at AS "createdAt"
                              FROM financial_adjustments f LEFT JOIN adjustment_approvals a ON a.adjustment_id = f.id WHERE f.receipt_id = $1 ORDER BY f.created_at`, [id])).rows;
      // Who took the money, for the printed receipt.
      const seller = (
        await c.query(`SELECT coalesce(o.legal_name, o.name) AS name, o.tax_number AS "taxNumber", coalesce(b.address, o.address) AS address, o.phone, o.email, b.name AS "branchName"
                          FROM receipts x JOIN branches b ON b.id = x.branch_id JOIN organisations o ON o.id = b.organisation_id WHERE x.id = $1`, [id])
      ).rows[0];
      return { ...r, adjustments, seller };
    });
  }

  /** A manager signs off a refund or correction recorded at the desk. The adjustment itself is not edited. */
  async approve(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const a = (await c.query(`SELECT f.branch_id AS "branchId", coalesce(f.approved_by, x.approved_by) AS "approvedBy" FROM financial_adjustments f LEFT JOIN adjustment_approvals x ON x.adjustment_id = f.id WHERE f.id = $1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Adjustment not found.');
      if (a.approvedBy) throw new ConflictException(problem('This has already been approved.', 'ALREADY_APPROVED'));
      await c.query(`INSERT INTO adjustment_approvals (adjustment_id, approved_by) VALUES ($1,$2)`, [id, user.id]);
      await writeAudit(c, user, a.branchId, 'adjustment.approve', ENTITY.ADJUSTMENT, id, {});
      return { id, approved: true };
    });
  }

  /** A mistake is fixed with a new adjustment, never by editing the receipt. Reception may handle small ones; a manager approves large ones. */
  async adjust(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(CreateAdjustment, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = (await c.query(`SELECT id, branch_id AS "branchId", rider_id AS "riderId", amount_minor AS "amountMinor", for_rider_package_id AS "packageId" FROM receipts WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('Receipt not found.');
      // A correction can go either way; everything else is an amount of money and must be positive.
      if (b.kind !== ADJUSTMENT_KIND.CORRECTION && b.amountMinor < 0) {
        throw new UnprocessableEntityException(problem('Enter the amount as a positive number.', PAYMENT_PROBLEM.AMOUNT_MISMATCH));
      }
      const isManager = user.role === ROLE.MANAGER || user.role === ROLE.OWNER;
      if (!isManager && Math.abs(b.amountMinor) > (await loadPolicy(c, r.branchId)).adjustmentManagerThresholdMinor) {
        throw new ForbiddenException(problem('An adjustment this large needs a manager.', PAYMENT_PROBLEM.NEEDS_MANAGER));
      }
      if (b.kind === ADJUSTMENT_KIND.REFUND) {
        // The receipt row is locked above, so two refunds on it are decided one after the other and the total can never exceed what was paid.
        const done = (await c.query(`SELECT coalesce(sum(amount_minor),0)::int AS n FROM financial_adjustments WHERE receipt_id = $1 AND kind = $2`, [id, ADJUSTMENT_KIND.REFUND])).rows[0].n as number;
        if (done + b.amountMinor > r.amountMinor) {
          throw new UnprocessableEntityException(problem(`Only ${((r.amountMinor - done) / 100).toFixed(2)} can still be refunded on this receipt.`, PAYMENT_PROBLEM.OVER_REFUND));
        }
      }
      const adj = (
        await c.query(
          `INSERT INTO financial_adjustments (branch_id, receipt_id, rider_id, kind, amount_minor, reason, requested_by, approved_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [r.branchId, id, r.riderId, b.kind, b.amountMinor, b.reason, user.id, isManager ? user.id : null],
        )
      ).rows[0];
      if (b.kind === ADJUSTMENT_KIND.REFUND) await queueForRider(c, r.riderId, { event: 'payment.refunded', branchId: r.branchId, dedupeKey: `adjustment:${adj.id}:refund`, data: { amountMinor: b.amountMinor, reason: b.reason } });
      // A refund or a credit is also a credit note against the invoice that receipt paid.
      if (b.kind === ADJUSTMENT_KIND.REFUND || b.kind === ADJUSTMENT_KIND.CREDIT) await issueCreditNote(c, { receiptId: id, adjustmentId: adj.id, amountMinor: b.amountMinor, reason: b.reason, userId: user.id });
      // A single ride whose money has all gone back (as a refund or as credit) was not bought after all: it cannot be booked again.
      if (r.packageId && (b.kind === ADJUSTMENT_KIND.REFUND || b.kind === ADJUSTMENT_KIND.CREDIT)) {
        const closed = await c.query(
          `UPDATE rider_packages SET status = 'cancelled' WHERE id = $1 AND status IN ('active', 'frozen') AND ${singleRideSql('$1')}
             AND (SELECT coalesce(sum(f.amount_minor), 0) FROM financial_adjustments f WHERE f.receipt_id = $2 AND f.kind IN ('refund', 'credit')) >= $3`,
          [r.packageId, id, r.amountMinor],
        );
        if (closed.rowCount) {
          await voidPackageInvoice(c, r.packageId);
          await writeAudit(c, user, r.branchId, AUDIT.PACKAGE_STATUS, ENTITY.PACKAGE, r.packageId, { to: 'cancelled', reason: 'Single ride money returned in full' });
        }
      }
      await writeAudit(c, user, r.branchId, AUDIT.ADJUSTMENT_CREATE, ENTITY.ADJUSTMENT, adj.id, { receiptId: id, kind: b.kind, amountMinor: b.amountMinor, reason: b.reason });
      return { id: adj.id as string, approved: isManager };
    });
  }
}
