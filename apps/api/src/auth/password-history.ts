import { BadRequestException } from '@nestjs/common';
import { PASSWORD_HISTORY } from '../config/constants.ts';
import { verifyPassword } from './password.ts';

/** A connection, a transaction or the pool: anything that can run a query. */
type Db = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** Refuses a new password that is one of the account's last PASSWORD_HISTORY (the current one and the ones it replaced). */
export async function refuseReusedPassword(c: Db, accountId: string, newPassword: string): Promise<void> {
  const rows = (await c.query(
    `SELECT password_hash FROM accounts WHERE id = $1 AND password_hash IS NOT NULL
     UNION ALL
     (SELECT password_hash FROM password_history WHERE account_id = $1 ORDER BY id DESC LIMIT $2)`,
    [accountId, PASSWORD_HISTORY - 1],
  )).rows as { password_hash: string }[];
  for (const r of rows) {
    if (await verifyPassword(newPassword, r.password_hash)) {
      throw new BadRequestException({
        message: `Choose a password you have not used recently. It cannot be one of your last ${PASSWORD_HISTORY}.`,
        problems: [{ field: 'newPassword', message: `cannot be one of your last ${PASSWORD_HISTORY} passwords` }],
      });
    }
  }
}

/** Call just before the password changes: keeps the one being replaced, and forgets any older than the ones that still count. */
export async function rememberPassword(c: Db, accountId: string): Promise<void> {
  await c.query(`INSERT INTO password_history (account_id, password_hash) SELECT id, password_hash FROM accounts WHERE id = $1 AND password_hash IS NOT NULL`, [accountId]);
  await c.query(`DELETE FROM password_history WHERE account_id = $1 AND id NOT IN (SELECT id FROM password_history WHERE account_id = $1 ORDER BY id DESC LIMIT $2)`, [accountId, PASSWORD_HISTORY - 1]);
}
