// Staff give an email address, and that person can then sign in online: there is no signing up on one's own.
import { UnprocessableEntityException } from '@nestjs/common';
import { writeAudit } from '../common/audit.ts';
import type { Tx } from '../common/sql.ts';
import { AUDIT, ENTITY, ROLE } from '../config/constants.ts';

/**
 * The customer account for this email, made if there is none yet, and joined to the branch. It has no password until the
 * person chooses one with a code sent to that address ("First time here?").
 */
export async function onlineAccount(c: Tx, branchId: string, who: { email?: string | null; name: string; phone?: string | null; allowLogin?: boolean }, actor: { id: string }): Promise<string> {
  const email = who.email?.trim().toLowerCase() || null;
  // Two requests for the same address are handled one after the other.
  if (email) await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`signup:${email}`]);
  // With no email there is nothing to match on: a mobile number may be shared, so it never joins two people.
  const found = email ? ((await c.query(`SELECT id, role FROM accounts WHERE lower(email) = $1`, [email])).rows[0] as { id: string; role: string } | undefined) : undefined;
  if (found && found.role !== ROLE.CUSTOMER) {
    const message = 'That email belongs to a staff account. Use another email for the family.';
    throw new UnprocessableEntityException({ message, problems: [{ code: 'EMAIL_IS_STAFF', field: 'email', message }] });
  }
  let id = found?.id;
  if (!id) {
    // Family members may share a number.
    const phone = who.phone ?? null;
    id = (await c.query(`INSERT INTO accounts (role, full_name, email, phone, login_allowed) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [ROLE.CUSTOMER, who.name, email, phone, who.allowLogin ?? true])).rows[0].id as string;
    await writeAudit(c, actor, branchId, AUDIT.ACCOUNT_CREATE, ENTITY.ACCOUNT, id, { role: ROLE.CUSTOMER, via: 'rider added by staff' });
  }
  await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, branchId]);
  return id;
}
