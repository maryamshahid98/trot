import type { Tx } from '../common/sql.ts';
import { queueForAccounts } from '../notifications/outbox.ts';

const ROLE_NAMES: Record<string, string> = { director: 'Club director', finance: 'Finance officer', scheduler: 'Scheduler', auditor: 'Auditor', coach: 'Coach', stable_hand: 'Stable manager', reception: 'Reception', manager: 'Manager' };

/** Tells a new staff member that their account exists and how to sign in. The password is never sent: their manager gives it to them. */
export async function staffWelcome(c: Tx, branchId: string, accountId: string, role: string, link: string | null): Promise<void> {
  const a = (await c.query(
    `SELECT a.full_name AS name, a.email, o.name AS "clubName"
       FROM accounts a JOIN branches br ON br.id = $2 JOIN organisations o ON o.id = br.organisation_id WHERE a.id = $1`,
    [accountId, branchId],
  )).rows[0] as { name: string; email: string; clubName: string } | undefined;
  if (!a) return;
  await queueForAccounts(c, [accountId], { event: 'auth.staff_welcome', branchId, dedupeKey: `staff-welcome:${accountId}`, data: { name: a.name, email: a.email, clubName: a.clubName, role: ROLE_NAMES[role] ?? role, link } });
}
