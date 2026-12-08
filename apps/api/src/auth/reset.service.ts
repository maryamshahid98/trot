import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { emailProblem, NOT_REGISTERED } from './unknown-email.ts';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { ACCOUNT_STATUS, AUDIT, ENTITY, ROLE } from '../config/constants.ts';
import { RateLimiter } from '../common/rate-limiter.ts';
import { DbService } from '../db/db.service.ts';
import { queueForAccounts } from '../notifications/outbox.ts';
import { hashPassword } from './password.ts';
import { refuseReusedPassword, rememberPassword } from './password-history.ts';

const MINUTES = 10;
const MAX_GUESSES = 5;
// A new code starts its own count of guesses, so one account also has a ceiling for the whole day, whatever the code.
const MAX_GUESSES_A_DAY = 15;
const MAX_CODES_A_DAY = 10;
const DAY_MS = 86_400_000;
const fingerprint = (accountId: string, code: string) => createHash('sha256').update(`${accountId}:${code}`).digest('hex');
const refused = () => new BadRequestException({ message: 'That code is not valid. Ask for a new one.', problems: [{ field: 'code', message: 'is not valid' }] });

/** A forgotten password is replaced with a one-time code sent to the account's own email or phone (IAM-001). */
@Injectable()
export class ResetService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  private async account(identifier: string) {
    return (
      await this.db.query(
        `SELECT a.id, a.role, (SELECT ab.branch_id::text FROM account_branches ab WHERE ab.account_id = a.id LIMIT 1) AS "branchId"
           FROM accounts a WHERE (lower(a.email) = lower($1) OR (a.phone = $1 AND (SELECT count(*) FROM accounts p WHERE p.phone = $1) = 1)) AND a.status = $2 AND a.login_allowed AND (a.password_hash IS NOT NULL OR a.role = $3) LIMIT 1`,
        [identifier, ACCOUNT_STATUS.ACTIVE, ROLE.CUSTOMER],
      )
    ).rows[0] as { id: string; role: string; branchId: string | null } | undefined;
  }

  /** An adult or child whom staff recorded with this email, before accounts were made with them, gets one now. */
  private async fromRider(identifier: string) {
    if (!identifier.includes('@')) return;
    const branches = (await this.db.query(`SELECT id FROM branches`)).rows.map((b) => b.id as string);
    await this.db.scoped({ branchIds: branches, role: 'manager' }, async (c) => {
      const r = (await c.query(`SELECT branch_id AS "branchId", full_name AS name FROM riders WHERE lower(email) = lower($1) AND anonymised_at IS NULL AND status <> 'archived' AND account_id IS NULL ORDER BY created_at LIMIT 1`, [identifier])).rows[0];
      if (!r || (await c.query(`SELECT 1 FROM accounts WHERE lower(email) = lower($1)`, [identifier])).rowCount) return;
      const id = (await c.query(`INSERT INTO accounts (role, full_name, email) VALUES ($1,$2,lower($3)) RETURNING id`, [ROLE.CUSTOMER, r.name, identifier])).rows[0].id as string;
      await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, r.branchId]);
    });
  }

  /** Answers the same for every address, unless only the club adds customers: then an unknown email is refused. */
  async forgot(identifier: string) {
    let a = await this.account(identifier);
    if (!a) a = (await this.fromRider(identifier), await this.account(identifier));
    if (!a && identifier.includes('@') && !this.config.auth.customerSelfService) throw new NotFoundException(emailProblem('EMAIL_NOT_REGISTERED', NOT_REGISTERED));
    if (a?.branchId) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await this.db.scoped({ branchIds: [a.branchId], role: 'manager' }, async (c) => {
        // At most one code a minute, and a few a day, for one account. The answer is the same either way.
        const recent = await c.query(`SELECT 1 FROM password_resets WHERE account_id = $1 AND created_at >= now() - interval '1 minute'`, [a.id]);
        if (recent.rowCount || !(await this.limiter.allow(`reset-code|${a.id}`, MAX_CODES_A_DAY, DAY_MS, c))) return;
        const made = await c.query(
          `INSERT INTO password_resets (account_id, code_hash, expires_at) VALUES ($1,$2, now() + make_interval(mins => $3))
           ON CONFLICT (account_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, created_at = now()
           WHERE password_resets.created_at < now() - interval '1 minute'`,
          [a.id, fingerprint(a.id, code), MINUTES],
        );
        if (made.rowCount) await queueForAccounts(c, [a.id], { event: 'auth.reset_code', branchId: a.branchId as string, dedupeKey: `reset:${a.id}:${Date.now()}`, data: { code, minutes: MINUTES } });
      });
    }
    return { ok: true };
  }

  async reset(identifier: string, code: string, newPassword: string) {
    const a = await this.account(identifier);
    if (!a) throw refused();
    const hash = await hashPassword(newPassword);
    const ok = await this.db.tx(async (c) => {
      const r = (await c.query(`SELECT code_hash AS "codeHash", attempts, expires_at > now() AS live FROM password_resets WHERE account_id = $1 FOR UPDATE`, [a.id])).rows[0];
      if (!r || !r.live || r.attempts >= MAX_GUESSES) return false;
      // Counted before the code is compared, so the day's ceiling holds whatever code is current.
      const within = await this.limiter.allow(`reset-guess|${a.id}`, MAX_GUESSES_A_DAY, DAY_MS, c);
      if (!within || !timingSafeEqual(Buffer.from(r.codeHash), Buffer.from(fingerprint(a.id, code)))) {
        await c.query(`UPDATE password_resets SET attempts = attempts + 1 WHERE account_id = $1`, [a.id]);
        await c.query(`INSERT INTO audit_log (actor_account_id, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)`, [a.id, AUDIT.RESET_CODE_REFUSED, ENTITY.ACCOUNT, a.id, JSON.stringify({ dayLimit: !within })]);
        return false; // committed, so the guess is counted
      }
      await refuseReusedPassword(c, a.id, newPassword); // the code was right, so saying why is safe; it stays usable
      await rememberPassword(c, a.id);
      await c.query(`UPDATE accounts SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [a.id, hash]);
      await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [a.id]);
      await c.query(`DELETE FROM password_resets WHERE account_id = $1`, [a.id]);
      await c.query(`INSERT INTO audit_log (actor_account_id, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)`, [a.id, AUDIT.PASSWORD_CHANGED, ENTITY.ACCOUNT, a.id, JSON.stringify({ by: 'reset code' })]);
      return true;
    });
    if (!ok) throw refused();
    return { ok: true };
  }
}
