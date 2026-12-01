// Someone who walked into the club has a rider profile (and perhaps bookings) before they ever have an account. When they
// sign in with the same email or phone, that profile becomes theirs, so they see it online.
import { writeAudit } from '../common/audit.ts';
import { ENTITY, ROLE } from '../config/constants.ts';
import type { DbService } from '../db/db.service.ts';

/**
 * Called only after a customer has proved who they are (password chosen with a code sent to them, or Google).
 * Only profiles nobody looks after yet are taken: no account of their own and no guardian. An adult becomes the account's own
 * rider; a child becomes its ward. A profile staff have already linked to someone is never moved.
 */
export async function linkWalkInRiders(db: DbService, accountId: string): Promise<number> {
  const branches = (await db.query(`SELECT id FROM branches`)).rows.map((b) => b.id as string);
  return db.scoped({ branchIds: branches, role: ROLE.CUSTOMER }, async (c) => {
    const found = (
      await c.query(
        `SELECT r.id, r.branch_id AS "branchId", (r.date_of_birth <= current_date - interval '18 years') AS adult
           FROM riders r JOIN accounts a ON a.id = $1 AND a.role = $2
          WHERE r.account_id IS NULL AND r.anonymised_at IS NULL AND r.status <> 'archived'
            AND NOT EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = r.id)
            AND (lower(r.email) = lower(a.email) OR regexp_replace(r.phone, '[ ()-]', '', 'g') = a.phone)
          ORDER BY r.created_at, r.id FOR UPDATE OF r`,
        [accountId, ROLE.CUSTOMER],
      )
    ).rows as { id: string; branchId: string; adult: boolean }[];
    let linked = 0;
    for (const r of found) {
      if (r.adult) {
        // One profile per person: a second adult sharing the address is left for staff to sort out.
        const done = await c.query(`UPDATE riders SET account_id = $2 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM riders x WHERE x.account_id = $2)`, [r.id, accountId]);
        if (!done.rowCount) continue;
      } else {
        await c.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id) VALUES ($1,$2)`, [accountId, r.id]);
      }
      await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [accountId, r.branchId]);
      await writeAudit(c, { id: accountId }, r.branchId, 'rider.linked_on_sign_in', ENTITY.RIDER, r.id, { as: r.adult ? 'self' : 'ward' });
      linked++;
    }
    return linked;
  });
}
