// Paying for a package in parts. Money paid is its receipts less refunds; it is owed only while the package's invoice is open.
// All its rides can be booked from the first payment; the rest of the money stays owed.
import type { Tx } from '../common/sql.ts';
import { LEDGER_REASON } from '../config/constants.ts';

/** SQL for the money kept for the package whose id is `id`. */
export const paidSql = (id: string) => `(coalesce((SELECT sum(x.amount_minor) FROM receipts x WHERE x.for_rider_package_id = ${id}), 0)
  - coalesce((SELECT sum(f.amount_minor) FROM financial_adjustments f JOIN receipts x ON x.id = f.receipt_id WHERE x.for_rider_package_id = ${id} AND f.kind = 'refund'), 0))::int`;

/** SQL for what is still to be paid on the rider_packages row called `rp`. */
export const dueSql = (rp: string) => `CASE WHEN EXISTS (SELECT 1 FROM invoices i WHERE i.rider_package_id = ${rp}.id AND i.status = 'issued')
  THEN greatest(${rp}.total_minor - ${paidSql(`${rp}.id`)}, 0) ELSE 0 END`;

/** Gives the package any of its rides it does not have yet, and returns how many it has. `key` makes one payment do it once. */
export async function unlockRides(c: Tx, packageId: string, classes: number, key: string, byAccount: string): Promise<number> {
  const had = (await c.query(`SELECT coalesce(sum(delta), 0)::int AS n FROM package_ledger WHERE rider_package_id = $1 AND reason = $2`, [packageId, LEDGER_REASON.PURCHASE])).rows[0].n as number;
  const more = classes - had;
  if (more <= 0) return had;
  await c.query(`INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key, by_account) VALUES ($1,$2,$3,$4,$5)`, [packageId, more, LEDGER_REASON.PURCHASE, `purchase:${key}`, byAccount]);
  return had + more;
}

/** A package the club cancels: the part never paid is no longer owed. (Running out of time does not do this.) */
export async function voidPackageInvoice(c: Tx, packageId: string) {
  await c.query(`UPDATE invoices SET status = 'voided', voided_at = now() WHERE rider_package_id = $1 AND status = 'issued'`, [packageId]);
}
