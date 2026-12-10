import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { AuthUser } from '../auth/decorators.ts';
import { OWNS_RIDER, writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import {
  AUDIT, ENTITY, LEDGER_REASON, PACKAGE_STATUS, PAYMENT_PROBLEM, PG_ERROR, RIDER_STATUS, ROLE,
} from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import type { Tx } from '../bookings/core.ts';
import { loadPolicy } from '../common/policy.ts';
import { AdjustPackage, CreatePackageType, IdParam, ListPackageTypes, PayPackage, SellPackage, SetPackageStatus, UpdatePackageType } from './payments.schemas.ts';
import { dueSql, paidSql, unlockRides, voidPackageInvoice } from './installments.ts';
import { issuePackageInvoice, markInvoicePaid } from './invoices.ts';
import { issueReceipt } from './receipts.ts';
import { pgErrorCode } from '../common/errors.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
const TYPE_COLS = `pt.id, pt.name, pt.classes, pt.price_minor AS "priceMinor", pt.valid_days AS "validDays", pt.active,
  pt.levels::text[] AS levels, pt.default_ride_type_id AS "defaultRideTypeId", pt.discount_minor AS "discountMinor"`;
const LIMIT_COLUMNS: Record<string, [string, string]> = { levels: ['levels', '::level[]'] };
const MS_DAY = 86_400_000;

/**
 * SQL: the rider_packages row `rp` is not finished with, so its rider cannot be sold another. It still has rides to book or rides
 * booked but not ridden, or money to pay. Expiry ends the rides but not the money; only cancelling the package does that.
 */
const inUseSql = (rp: string) => `(${dueSql(rp)} > 0 OR (${rp}.status IN ('active','frozen') AND (${rp}.valid_until IS NULL OR ${rp}.valid_until > now()) AND (
     coalesce((SELECT sum(l.delta) FROM package_ledger l WHERE l.rider_package_id = ${rp}.id), 0) > 0
  OR coalesce((SELECT -sum(l.delta) FROM package_ledger l JOIN bookings b ON b.id = l.booking_id
                WHERE l.rider_package_id = ${rp}.id AND l.reason IN ('use','return') AND b.status IN ('pending_office_payment','confirmed','checked_in')), 0) > 0)))`;

@Injectable()
export class PackagesService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async listTypes(query: unknown, user: AuthUser) {
    const q = parse(ListPackageTypes, query);
    const branchId = branchFor(q.branchId, user);
    // Only staff see retired types. A customer sees what can be bought today.
    const all = q.includeInactive === 'true' && user.role !== ROLE.CUSTOMER;
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => ({
      packageTypes: (await c.query(`SELECT ${TYPE_COLS} FROM package_types pt WHERE pt.branch_id = $1 AND ($2::boolean OR pt.active) ORDER BY pt.price_minor, pt.name`, [branchId, all])).rows,
    }));
  }

  async createType(body: unknown, user: AuthUser) {
    const b = parse(CreatePackageType, body);
    const branchId = branchFor(b.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const id: string = (
        await c.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, valid_days) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
          branchId, b.name, b.classes, b.priceMinor, b.validDays ?? null,
        ])
      ).rows[0].id;
      if (b.defaultRideTypeId) await this.setDefaultRide(c, id, branchId, b.defaultRideTypeId);
      if (b.discountMinor !== undefined) await this.setDiscount(c, id, b.priceMinor, b.discountMinor);
      const given = b as Record<string, unknown>;
      const keys = Object.keys(LIMIT_COLUMNS).filter((k) => given[k] !== undefined);
      if (keys.length) await c.query(`UPDATE package_types SET ${keys.map((k, i) => `${LIMIT_COLUMNS[k][0]} = $${i + 2}${LIMIT_COLUMNS[k][1]}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => given[k])]);
      await writeAudit(c, user, branchId, AUDIT.PACKAGE_TYPE_CREATE, ENTITY.PACKAGE_TYPE, id, { name: b.name, classes: b.classes, priceMinor: b.priceMinor });
      return { id };
    });
  }

  /** Changes apply to future sales only. Packages already sold keep what the rider paid for. */
  async updateType(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b: Record<string, unknown> = parse(UpdatePackageType, body);
    const COLUMNS: Record<string, string> = { name: 'name', classes: 'classes', priceMinor: 'price_minor', validDays: 'valid_days', active: 'active' };
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const t = (await c.query(`SELECT id, branch_id AS "branchId", price_minor AS "priceMinor", discount_minor AS "discountMinor" FROM package_types WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!t) throw new NotFoundException('Package type not found.');
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [key, col] of Object.entries(COLUMNS)) {
        if (!(key in b)) continue;
        params.push(b[key]);
        sets.push(`${col} = $${params.length}`);
      }
      for (const [key, [col, cast]] of Object.entries(LIMIT_COLUMNS)) {
        if (b[key] === undefined) continue;
        params.push(b[key]);
        sets.push(`${col} = $${params.length}${cast}`);
      }
      // Price and discount are checked together, whichever of the two changes.
      const price = (b.priceMinor as number | undefined) ?? (t.priceMinor as number);
      const discount = (b.discountMinor as number | undefined) ?? (t.discountMinor as number);
      if (discount > price) throw new UnprocessableEntityException(problem('The discount is more than the price.', PAYMENT_PROBLEM.AMOUNT_MISMATCH));
      if (b.discountMinor !== undefined) {
        params.push(b.discountMinor);
        sets.push(`discount_minor = $${params.length}`);
      }
      if (sets.length) await c.query(`UPDATE package_types SET ${sets.join(', ')} WHERE id = $1`, params);
      if (b.defaultRideTypeId !== undefined) await this.setDefaultRide(c, id, t.branchId, b.defaultRideTypeId as string | null);
      await writeAudit(c, user, t.branchId, AUDIT.PACKAGE_TYPE_UPDATE, ENTITY.PACKAGE_TYPE, id, b);
      return (await c.query(`SELECT ${TYPE_COLS} FROM package_types pt WHERE pt.id = $1`, [id])).rows[0];
    });
  }

  private async setDiscount(c: Tx, packageTypeId: string, priceMinor: number, discountMinor: number) {
    if (discountMinor > priceMinor) throw new UnprocessableEntityException(problem('The discount is more than the price.', PAYMENT_PROBLEM.AMOUNT_MISMATCH));
    await c.query(`UPDATE package_types SET discount_minor = $2 WHERE id = $1`, [packageTypeId, discountMinor]);
  }

  private async setDefaultRide(c: Tx, packageTypeId: string, branchId: string, rideTypeId: string | null) {
    if (rideTypeId && !(await c.query(`SELECT 1 FROM ride_types WHERE id = $1 AND branch_id = $2`, [rideTypeId, branchId])).rowCount) {
      throw new UnprocessableEntityException(problem('That ride type does not exist in this branch.', 'RIDE_TYPE_NOT_FOUND'));
    }
    await c.query(`UPDATE package_types SET default_ride_type_id = $2 WHERE id = $1`, [packageTypeId, rideTypeId]);
  }

  /** A rider's packages with what is left in each. Customers see their own and their wards'. */
  async listForRider(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      await this.rider(c, id, user, false);
      const rows = (
        await c.query(
          `SELECT rp.id, rp.number, rp.status, rp.purchased_at AS "purchasedAt", rp.valid_until AS "validUntil", pt.name, rp.rider_id AS "riderId",
                  coalesce((SELECT sum(l.delta) FROM package_ledger l WHERE l.rider_package_id = rp.id), 0)::int AS balance,
                  pt.classes AS "ridesTotal", ${inUseSql('rp')} AS "inUse",
                  (SELECT coalesce(-sum(l.delta), 0) FROM package_ledger l JOIN bookings b ON b.id = l.booking_id WHERE l.rider_package_id = rp.id AND l.reason IN ('use','return') AND b.status IN ('pending_office_payment','confirmed','checked_in'))::int AS booked,
                  (SELECT coalesce(-sum(l.delta), 0) FROM package_ledger l JOIN bookings b ON b.id = l.booking_id WHERE l.rider_package_id = rp.id AND l.reason IN ('use','return') AND b.status IN ('completed','no_show'))::int AS used,
                  pt.default_ride_type_id AS "defaultRideTypeId", pt.levels::text[] AS levels, coalesce((SELECT sum(l.delta) FROM package_ledger l WHERE l.rider_package_id = rp.id AND l.reason = 'purchase'), 0)::int AS "ridesUnlocked",
                  rp.price_minor AS "priceMinor", rp.discount_minor AS "discountMinor", rp.total_minor AS "totalMinor", ${paidSql('rp.id')} AS "paidMinor", ${dueSql('rp')} AS "dueMinor"
             FROM rider_packages rp JOIN package_types pt ON pt.id = rp.package_type_id
            WHERE rp.rider_id = $1
            ORDER BY rp.purchased_at DESC`,
          [id],
        )
      ).rows;
      return { packages: rows };
    });
  }

  async ledger(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const pk = (
        await c.query(`SELECT rp.id FROM rider_packages rp JOIN riders r ON r.id = rp.rider_id WHERE rp.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})`, [id, user.role === ROLE.CUSTOMER, user.id])
      ).rows[0];
      if (!pk) throw new NotFoundException('Package not found.');
      const entries = (await c.query(`SELECT l.id, l.delta, l.reason, l.note, l.booking_id AS "bookingId", l.at, (SELECT r.full_name FROM bookings b JOIN riders r ON r.id = b.rider_id WHERE b.id = l.booking_id) AS "riderName",
        (SELECT coalesce(t.name, o.title) FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id LEFT JOIN ride_types t ON t.id = o.ride_type_id WHERE b.id = l.booking_id) AS "rideType",
        (SELECT lower(o.during) FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE b.id = l.booking_id) AS "startsAt",
        (SELECT b.number FROM bookings b WHERE b.id = l.booking_id) AS "bookingNumber" FROM package_ledger l WHERE l.rider_package_id = $1 ORDER BY l.at, l.id`, [id])).rows;
      return { entries, balance: entries.reduce((s: number, e) => s + e.delta, 0) };
    });
  }

  private async rider(c: Tx, id: string, user: AuthUser, lock: boolean) {
    const r = (
      await c.query(
        `SELECT r.id, r.branch_id AS "branchId", r.status FROM riders r WHERE r.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})${lock ? ' FOR UPDATE OF r' : ''}`,
        [id, user.role === ROLE.CUSTOMER, user.id],
      )
    ).rows[0];
    if (!r) throw new NotFoundException('Rider not found.');
    return r;
  }

  /** The desk sells a package, paid at once or in parts: the package, its invoice, the first receipt and all its rides, all or nothing. */
  async sell(rawId: string, body: unknown, user: AuthUser) {
    const { id: riderId } = parse(IdParam, { id: rawId });
    const b = parse(SellPackage, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const rider = await this.rider(c, riderId, user, true);
      if (rider.status !== RIDER_STATUS.ACTIVE) throw new UnprocessableEntityException(problem('Only an approved rider can buy a package.', PAYMENT_PROBLEM.RIDER_NOT_ACTIVE));
      const type = (await c.query(`SELECT id, name, branch_id AS "branchId", classes, price_minor AS "priceMinor", discount_minor AS "discountMinor", valid_days AS "validDays", active FROM package_types WHERE id = $1`, [b.packageTypeId])).rows[0];
      if (!type || !type.active || type.branchId !== rider.branchId) throw new UnprocessableEntityException(problem('That package is not on sale for this rider\'s branch.', PAYMENT_PROBLEM.PACKAGE_TYPE_UNAVAILABLE));
      // The rider is locked above, so two desks selling at once cannot both get past this.
      const held = (await c.query(`SELECT pt.name, ${dueSql('rp')} > 0 AS owes FROM rider_packages rp JOIN package_types pt ON pt.id = rp.package_type_id WHERE rp.rider_id = $1 AND ${inUseSql('rp')} LIMIT 1`, [riderId])).rows[0];
      if (held) throw new ConflictException(problem(held.owes ? `Money is still owed for "${held.name}". A new package can be sold once it is paid.` : `This rider has not used up "${held.name}" yet. A new package can be sold once it is used up.`, PAYMENT_PROBLEM.PACKAGE_IN_USE));
      const price = type.priceMinor as number;
      const discount = b.discountMinor ?? (type.discountMinor as number);
      if (discount > price) throw new UnprocessableEntityException(problem('The discount is more than the price.', PAYMENT_PROBLEM.AMOUNT_MISMATCH));
      // More off than the package normally has is money given away, so a large amount needs a manager, as an adjustment does.
      const extra = discount - (type.discountMinor as number);
      if (extra > 0 && user.role !== ROLE.MANAGER && user.role !== ROLE.OWNER && extra > (await loadPolicy(c, rider.branchId)).adjustmentManagerThresholdMinor) {
        throw new ForbiddenException(problem('A discount this large needs a manager.', PAYMENT_PROBLEM.NEEDS_MANAGER));
      }
      const total = price - discount;
      const paid = b.amountMinor ?? total;
      if (paid > total || (total > 0 && paid === 0)) throw new UnprocessableEntityException(problem(`Enter an amount up to ${(total / 100).toFixed(2)}.`, PAYMENT_PROBLEM.AMOUNT_MISMATCH));

      const validUntil = type.validDays === null ? null : new Date(Date.now() + type.validDays * MS_DAY).toISOString();
      const pk = (
        await c.query(`INSERT INTO rider_packages (rider_id, package_type_id, status, valid_until, price_minor, discount_minor, total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [
          riderId, type.id, PACKAGE_STATUS.ACTIVE, validUntil, price, discount, total,
        ])
      ).rows[0];
      // A free package has nothing to receipt.
      const receipt = paid > 0 ? await issueReceipt(c, { branchId: rider.branchId, riderId, amountMinor: paid, method: b.method, terminalRef: b.terminalRef, packageId: pk.id, userId: user.id }) : null;
      if (receipt) await issuePackageInvoice(c, { branchId: rider.branchId, riderId, packageId: pk.id, description: `${type.name} (${type.classes} classes)`, grossMinor: total, receiptId: paid === total ? receipt.id : undefined, userId: user.id });
      const unlocked = await unlockRides(c, pk.id, type.classes, pk.id, user.id);
      await writeAudit(c, user, rider.branchId, AUDIT.PACKAGE_SELL, ENTITY.PACKAGE, pk.id, { riderId, packageTypeId: type.id, receipt: receipt?.number ?? null, totalMinor: total, discountMinor: discount, paidMinor: paid });
      return { id: pk.id as string, classes: type.classes as number, validUntil, receipt, totalMinor: total, paidMinor: paid, dueMinor: total - paid, ridesUnlocked: unlocked };
    });
  }

  /** The next installment of a package: a receipt, and the invoice paid when nothing is left. */
  async pay(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(PayPackage, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      // The package row is locked first, so two payments are taken one after the other and can never exceed the total.
      const pk = (
        await c.query(
          `SELECT rp.id, rp.status, rp.rider_id AS "riderId", r.branch_id AS "branchId", rp.total_minor AS "totalMinor", pt.classes
             FROM rider_packages rp JOIN riders r ON r.id = rp.rider_id JOIN package_types pt ON pt.id = rp.package_type_id WHERE rp.id = $1 FOR UPDATE OF rp`,
          [id],
        )
      ).rows[0];
      if (!pk) throw new NotFoundException('Package not found.');
      if (pk.status !== PACKAGE_STATUS.ACTIVE && pk.status !== PACKAGE_STATUS.FROZEN && pk.status !== PACKAGE_STATUS.EXPIRED) throw new ConflictException(problem(`A ${pk.status} package cannot be paid for.`, PAYMENT_PROBLEM.PACKAGE_STATUS_LOCKED));
      // Read after the lock, so a payment just made by someone else is counted.
      const now = (
        await c.query(`SELECT ${dueSql('rp')} AS due, ${paidSql('rp.id')} AS paid, (SELECT i.id FROM invoices i WHERE i.rider_package_id = rp.id) AS "invoiceId" FROM rider_packages rp WHERE rp.id = $1`, [id])
      ).rows[0] as { due: number; paid: number; invoiceId: string | null };
      if (now.due <= 0) throw new ConflictException(problem('Nothing is owed on this package.', PAYMENT_PROBLEM.ALREADY_PAID));
      if (b.amountMinor <= 0 || b.amountMinor > now.due) throw new UnprocessableEntityException(problem(`Enter an amount up to ${(now.due / 100).toFixed(2)}.`, PAYMENT_PROBLEM.AMOUNT_MISMATCH));

      const receipt = await issueReceipt(c, { branchId: pk.branchId, riderId: pk.riderId, amountMinor: b.amountMinor, method: b.method, terminalRef: b.terminalRef, packageId: id, userId: user.id });
      const due = now.due - b.amountMinor;
      if (due === 0) await markInvoicePaid(c, now.invoiceId!, receipt.id);
      const unlocked = pk.status === PACKAGE_STATUS.EXPIRED ? 0 : await unlockRides(c, id, pk.classes, receipt.id, user.id);
      await writeAudit(c, user, pk.branchId, AUDIT.PAYMENT_RECORD, ENTITY.PACKAGE, id, { amountMinor: b.amountMinor, method: b.method, receipt: receipt.number, dueMinor: due });
      return { id, receipt, dueMinor: due, ridesUnlocked: unlocked };
    });
  }

  async adjust(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(AdjustPackage, body);
    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        const pk = (await c.query(`SELECT rp.id, r.branch_id AS "branchId" FROM rider_packages rp JOIN riders r ON r.id = rp.rider_id WHERE rp.id = $1 FOR UPDATE OF rp`, [id])).rows[0];
        if (!pk) throw new NotFoundException('Package not found.');
        // A fresh key each time: two deliberate adjustments are two adjustments. The ledger itself is the record.
        const ins = (
          await c.query(`INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key, note, by_account) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [
            id, b.delta, LEDGER_REASON.ADJUSTMENT, `adj:${crypto.randomUUID()}`, b.reason, user.id,
          ])
        ).rows[0];
        await writeAudit(c, user, pk.branchId, AUDIT.PACKAGE_ADJUST, ENTITY.PACKAGE, id, { delta: b.delta, reason: b.reason, ledgerId: ins.id });
        const balance = (await c.query(`SELECT coalesce(sum(delta),0)::int AS n FROM package_ledger WHERE rider_package_id = $1`, [id])).rows[0].n;
        return { id, balance: balance as number };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.CHECK_VIOLATION) throw new UnprocessableEntityException(problem('The balance cannot go below zero.', PAYMENT_PROBLEM.INSUFFICIENT_BALANCE));
      throw e;
    }
  }

  async setStatus(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetPackageStatus, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const pk = (await c.query(`SELECT rp.id, rp.status, r.branch_id AS "branchId" FROM rider_packages rp JOIN riders r ON r.id = rp.rider_id WHERE rp.id = $1 FOR UPDATE OF rp`, [id])).rows[0];
      if (!pk) throw new NotFoundException('Package not found.');
      if (pk.status === b.status) throw new ConflictException(problem(`The package is already ${b.status}.`, PAYMENT_PROBLEM.SAME_STATUS));
      // Only a package that is in use can be frozen or cancelled, and a cancelled one stays cancelled (refund the balance with an adjustment).
      const writeOff = pk.status === PACKAGE_STATUS.EXPIRED && b.status === PACKAGE_STATUS.CANCELLED
        && ((await c.query(`SELECT 1 FROM invoices WHERE rider_package_id = $1 AND status = 'issued'`, [id])).rowCount ?? 0) > 0;
      const movable = pk.status === PACKAGE_STATUS.ACTIVE || pk.status === PACKAGE_STATUS.FROZEN || writeOff;
      if (!movable) throw new ConflictException(problem(`A ${pk.status} package cannot be changed.`, PAYMENT_PROBLEM.PACKAGE_STATUS_LOCKED));
      await c.query(`UPDATE rider_packages SET status = $2 WHERE id = $1`, [id, b.status]);
      if (b.status === PACKAGE_STATUS.CANCELLED) await voidPackageInvoice(c, id);
      await writeAudit(c, user, pk.branchId, AUDIT.PACKAGE_STATUS, ENTITY.PACKAGE, id, { from: pk.status, to: b.status, reason: b.reason });
      return { id, status: b.status };
    });
  }
}
