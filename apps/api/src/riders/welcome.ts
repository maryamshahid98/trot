import type { Tx } from '../common/sql.ts';
import { queueForAccounts } from '../notifications/outbox.ts';

const details = async (c: Tx, accountId: string) =>
  (await c.query(
    `SELECT a.full_name AS name, a.email, a.login_allowed AS login, a.password_hash IS NOT NULL AS "hasPassword",
            (SELECT o.name FROM organisations o JOIN branches br ON br.organisation_id = o.id JOIN account_branches ab ON ab.branch_id = br.id WHERE ab.account_id = a.id LIMIT 1) AS "clubName",
            EXISTS (SELECT 1 FROM notification_outbox n WHERE n.account_id = a.id AND n.event = 'auth.welcome') AS welcomed
       FROM accounts a WHERE a.id = $1`,
    [accountId],
  )).rows[0] as { name: string; email: string | null; login: boolean; hasPassword: boolean; clubName: string | null; welcomed: boolean } | undefined;

/**
 * Tells a new account holder how to sign in the first time. No password is ever sent. "again" is for a new address or staff asking
 * for it to be re-sent; otherwise it goes once, and not to someone who already has a password.
 */
export async function welcome(c: Tx, branchId: string, accountId: string, link: string | null, again = false): Promise<void> {
  const a = await details(c, accountId);
  if (!a?.email || !a.login || (!again && (a.welcomed || a.hasPassword))) return;
  // Asked for again: at most one a minute to one address.
  const key = again ? `welcome:${accountId}:${a.email}:${Math.floor(Date.now() / 60_000)}` : `welcome:${accountId}`;
  await queueForAccounts(c, [accountId], { event: 'auth.welcome', branchId, dedupeKey: key, data: { name: a.name, email: a.email, clubName: a.clubName, link } });
}

/** Sent to the address being replaced, so it must be queued before the change. */
export async function emailChanging(c: Tx, branchId: string, accountId: string): Promise<void> {
  const a = await details(c, accountId);
  if (!a?.email) return;
  await queueForAccounts(c, [accountId], { event: 'auth.email_changed', branchId, dedupeKey: `email:${accountId}:${Date.now()}`, data: { name: a.name, clubName: a.clubName } });
}
