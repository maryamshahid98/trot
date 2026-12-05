import { ConflictException } from '@nestjs/common';
import type { Tx } from '../common/sql.ts';

/** Whose email this may rightly be: the person being edited, and the accounts that stand for them. */
export interface SamePerson { accountIds?: (string | null | undefined)[]; riderId?: string }

/**
 * One email belongs to one person, whatever its capital letters: it is refused if any account, or any rider, already has it.
 * A parent's children are linked to the parent's account, so they do not need an email of their own.
 */
export async function assertEmailFree(c: Tx, email: string, mine: SamePerson = {}, opts: { hint?: string; named?: boolean; registering?: boolean } = {}): Promise<void> {
  const address = email.trim().toLowerCase();
  // Two requests for the same address are handled one after the other.
  await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`signup:${address}`]);
  const accounts = (mine.accountIds ?? []).filter(Boolean);
  const holder = (
    await c.query(
      `SELECT full_name AS name FROM accounts a WHERE lower(email) = $1 AND NOT (id = ANY($2::uuid[]))
          -- When registering: a customer who signed up but is nobody's rider or parent yet is not registered, and is joined up.
          AND NOT ($4::boolean AND a.role = 'customer' AND NOT EXISTS (SELECT 1 FROM riders r WHERE r.account_id = a.id) AND NOT EXISTS (SELECT 1 FROM guardian_riders g WHERE g.guardian_account_id = a.id))
       UNION ALL
       SELECT full_name FROM riders WHERE lower(email) = $1 AND anonymised_at IS NULL AND ($3::uuid IS NULL OR id <> $3) AND NOT coalesce(account_id = ANY($2::uuid[]), false)
       LIMIT 1`,
      [address, accounts, mine.riderId ?? null, !!opts.registering],
    )
  ).rows[0] as { name: string | null } | undefined;
  if (!holder) return;
  // A family is told only that the address is taken, never whose it is.
  const message = `This email is already registered${opts.named !== false && holder.name ? ` to ${holder.name}` : ''}.${opts.hint ?? ''}`;
  throw new ConflictException({ message, problems: [{ code: 'EMAIL_TAKEN', message }] });
}
