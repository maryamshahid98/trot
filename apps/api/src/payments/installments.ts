// Paying for a package in parts. Money paid is its receipts less refunds; it is owed only while the package's invoice is open.
// Rides unlock in proportion to the money paid, so nobody rides on money not yet received.
import type { Tx } from '../common/sql.ts';
import { LEDGER_REASON } from '../config/constants.ts';

/** SQL for the money kept for the package whose id is `id`. */
export const paidSql = (id: string) => `(coalesce((SELECT sum(x.amount_minor) FROM receipts x WHERE x.for_rider_package_id = ${id}), 0)
  - coalesce((SELECT sum(f.amount_minor) FROM financial_adjustments f JOIN receipts x ON x.id = f.receipt_id WHERE x.for_rider_package_id = ${id} AND f.kind = 'refund'), 0))::int`;

/** SQL for what is still to be paid on the rider_packages row called `rp`. */
export const dueSql = (rp: string) => `CASE WHEN EXISTS (SELECT 1 FROM invoices i WHERE i.rider_package_id = ${rp}.id AND i.status = 'issued')
  THEN greatest(${rp}.total_minor - ${paidSql(`${rp}.id`)}, 0) ELSE 0 END`;

/** How many rides this much money pays for. The last payment unlocks whatever is left. */
export const ridesPaidFor = (classes: number, paidMinor: number, totalMinor: number) =>
  paidMinor >= totalMinor ? classes : Math.floor((classes * paidMinor) / totalMinor);

/** Adds to the package the rides the latest payment paid for, and returns how many are unlocked now. `key` makes one payment unlock once. */
export async function unlockRides(c: Tx, packageId: string, classes: number, paidMinor: number, totalMinor: number, key: string, byAccount: string): Promise<number> {
  const had = (await c.query(`SELECT coalesce(sum(delta), 0)::int AS n FROM package_ledger WHERE rider_package_id = $1 AND reason = $2`, [packageId, LEDGER_REASON.PURCHASE])).rows[0].n as number;
  const more = ridesPaidFor(classes, paidMinor, totalMinor) - had;
  if (more <= 0) return had;
  await c.query(`INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key, by_account) VALUES ($1,$2,$3,$4,$5)`, [packageId, more, LEDGER_REASON.PURCHASE, `purchase:${key}`, byAccount]);
  return had + more;
}

/** A cancelled or expired package: the part never paid is no longer owed. */
export async function voidPackageInvoice(c: Tx, packageId: string) {
  await c.query(`UPDATE invoices SET status = 'voided', voided_at = now() WHERE rider_package_id = $1 AND status = 'issued'`, [packageId]);
}
