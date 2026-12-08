import { emailProblem, NO_PASSWORD_YET, NOT_REGISTERED } from './unknown-email.ts';
import { BadRequestException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import type pg from 'pg';
import { errorMessage } from '../common/errors.ts';
import { ACCOUNT_STATUS, AUDIT, ENTITY, LIMITS, ROLE } from '../config/constants.ts';
import { linkWalkInRiders } from './link-riders.ts';
import { queueForAccounts } from '../notifications/outbox.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { DbService } from '../db/db.service.ts';
import type { AuthUser } from './decorators.ts';
import { dummyHash, hashPassword, verifyPassword } from './password.ts';
import { refuseReusedPassword, rememberPassword } from './password-history.ts';
import { hashToken, TokenService } from './tokens.ts';

// One message for every sign-in failure, so the answer never reveals which accounts exist or are locked.
const invalid = () => new UnauthorizedException('Invalid credentials.');
const invalidSession = () => new UnauthorizedException('Your session is not valid. Please sign in again.');

/** The columns of an account that a new session needs. */
export interface SessionAccount { id: string; role: string; full_name: string | null; locale: string; theme: string }

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async audit(c: { query(text: string, params?: unknown[]): Promise<unknown> }, accountId: string, action: string, detail: object = {}) {
    // accountId is sent twice: Postgres cannot give one placeholder two types (uuid for the actor, text for entity_id).
    await c.query(`INSERT INTO audit_log (actor_account_id, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)`, [
      accountId, action, ENTITY.ACCOUNT, accountId, JSON.stringify(detail),
    ]);
  }

  private async newRefresh(c: pg.PoolClient, accountId: string, familyId: string | null, userAgent?: string) {
    const t = this.tokens.newRefreshToken();
    const ins = await c.query(
      `INSERT INTO refresh_tokens (account_id, family_id, token_hash, expires_at, user_agent)
       VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), $3, now() + make_interval(days => $4::int), $5) RETURNING family_id`,
      [accountId, familyId, t.hash, this.config.auth.refreshTtlDays, (userAgent ?? '').slice(0, LIMITS.userAgentMax)],
    );
    return { token: t.token, familyId: ins.rows[0].family_id as string };
  }

  /** Counts a wrong password (or a wrong code) against the account, and locks it after too many. */
  async registerFailure(accountId: string, detail: object = {}) {
    const { maxFailedLogins, lockoutMinutes } = this.config.auth;
    const u = await this.db.query(
      `UPDATE accounts
          SET failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
              locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3::int) ELSE locked_until END
        WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING (locked_until IS NOT NULL AND locked_until > now()) AS now_locked, (failed_logins = 0 AND locked_until > now()) AS just_locked`,
      [accountId, maxFailedLogins, lockoutMinutes],
    );
    await this.audit(this.db, accountId, AUDIT.LOGIN_FAILED, { lockedNow: !!u.rows[0]?.now_locked, ...detail });
    // The sign-in screen says the same thing for every failure, so the person who owns the account would never know. Tell them by message.
    if (u.rows[0]?.just_locked) await this.tellLocked(accountId, lockoutMinutes);
  }

  /**
   * Asked AFTER the password or code has been checked. Guesses sent together all pass the first look at the lock, so a right
   * one counts only if the account is still not locked now. The row lock waits for a wrong guess that is being counted.
   */
  async notLocked(accountId: string): Promise<boolean> {
    const r = await this.db.query(`SELECT 1 FROM accounts WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now()) FOR UPDATE`, [accountId]);
    return r.rowCount === 1;
  }

  /** Sends the account's owner a message that it is locked and for how long. A problem here must never stop the sign-in answer. */
  private async tellLocked(accountId: string, minutes: number) {
    try {
      const branch = (await this.db.query(`SELECT branch_id::text AS id FROM account_branches WHERE account_id = $1 LIMIT 1`, [accountId])).rows[0]?.id as string | undefined;
      if (!branch) return;
      await this.db.scoped({ branchIds: [branch], role: ROLE.MANAGER }, (c) => queueForAccounts(c, [accountId], { event: 'auth.account_locked', branchId: branch, dedupeKey: `locked:${accountId}:${Date.now()}`, data: { minutes } }));
    } catch (e) {
      this.log.warn(`Could not queue the lock message: ${errorMessage(e)}`);
    }
  }

  /**
   * Checks the password. If the account has two-step sign-in on, the answer is a short-lived token (mfaRequired) and the sign-in is
   * finished by MfaService.verifyLogin once the code is right; otherwise the session starts at once.
   */
  async login(input: { identifier: string; password: string }, userAgent?: string) {
    const r = await this.db.query(
      `SELECT id, role, full_name, status, password_hash, login_allowed, locale, theme,
              (locked_until IS NOT NULL AND locked_until > now()) AS is_locked
         FROM accounts WHERE lower(email) = lower($1) OR (phone = $1 AND (SELECT count(*) FROM accounts p WHERE p.phone = $1) = 1) LIMIT 1`,
      [input.identifier],
    );
    const a = r.rows[0];
    if (!this.config.auth.customerSelfService && input.identifier.includes('@')) {
      if (!a) throw new UnauthorizedException(emailProblem('EMAIL_NOT_REGISTERED', NOT_REGISTERED));
      if (a.status === ACCOUNT_STATUS.ACTIVE && a.role === ROLE.CUSTOMER && !a.password_hash) throw new UnauthorizedException(emailProblem('NO_PASSWORD_YET', NO_PASSWORD_YET));
    }
    if (!a || a.status !== ACCOUNT_STATUS.ACTIVE || !a.login_allowed || !a.password_hash || a.is_locked) {
      await verifyPassword(input.password, await dummyHash()); // same effort as a real check
      throw invalid();
    }
    if (!(await verifyPassword(input.password, a.password_hash))) {
      await this.registerFailure(a.id);
      throw invalid();
    }
    if (!(await this.notLocked(a.id))) throw invalid();
    const mfa = await this.db.query(`SELECT 1 FROM account_mfa WHERE account_id = $1 AND confirmed_at IS NOT NULL`, [a.id]);
    if (mfa.rowCount) return { mfaRequired: true as const, mfaToken: await this.tokens.signMfa(a.id), expiresIn: LIMITS.mfaTokenSeconds };
    return this.startSession(a as SessionAccount, userAgent);
  }

  /** The sign-in is complete (password, and the code if there is one): clear the failure count and hand out the tokens. */
  async startSession(a: SessionAccount, userAgent?: string) {
    const { accessTtlSeconds } = this.config.auth;
    // Done first, so the sign-in answer already knows every branch. A problem here must never stop someone signing in.
    if (a.role === ROLE.CUSTOMER) await linkWalkInRiders(this.db, a.id).catch((e: unknown) => this.log.warn(`Linking riders failed for account ${a.id}: ${errorMessage(e)}`));
    return this.db.tx(async (c) => {
      await c.query('UPDATE accounts SET failed_logins = 0, locked_until = NULL WHERE id = $1', [a.id]);
      const branches = await c.query(`SELECT branch_id::text AS id FROM account_branches WHERE account_id = $1`, [a.id]);
      const session = await this.newRefresh(c, a.id, null, userAgent);
      await this.audit(c, a.id, AUDIT.LOGIN);
      return {
        accessToken: await this.tokens.signAccess(a.id, session.familyId),
        refreshToken: session.token,
        expiresIn: accessTtlSeconds,
        user: { id: a.id, role: a.role, fullName: a.full_name, locale: a.locale, theme: a.theme, branchIds: branches.rows.map((b: { id: string }) => b.id) },
      };
    });
  }

  /** Swaps a refresh token for a new pair. Each refresh token works once; presenting a used one cancels the whole sign-in. */
  async refresh(token: string, userAgent?: string) {
    const outcome = await this.db.tx(async (c) => {
      const row = (
        await c.query(`SELECT id, account_id, family_id, expires_at <= now() AS expired, used_at, revoked_at,
                ($2::int > 0 AND last_seen_at <= now() - make_interval(mins => $2::int)) AS idle
           FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`, [hashToken(token), this.config.auth.idleMinutes])
      ).rows[0];
      if (!row || row.revoked_at) return { ok: false as const };
      if (row.used_at) {
        // A token that was already swapped is being used again: assume it was copied and end this sign-in everywhere.
        await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, [row.family_id]);
        await this.audit(c, row.account_id, AUDIT.REFRESH_REUSE_DETECTED);
        return { ok: false as const };
      }
      if (row.expired) return { ok: false as const };
      if (row.idle) {
        // Nobody used this sign-in for too long: it ends, and the person signs in again.
        await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, [row.family_id]);
        return { ok: false as const };
      }
      const acct = (await c.query(`SELECT status, login_allowed FROM accounts WHERE id = $1`, [row.account_id])).rows[0];
      if (!acct || acct.status !== ACCOUNT_STATUS.ACTIVE || !acct.login_allowed) return { ok: false as const };

      await c.query(`UPDATE refresh_tokens SET used_at = now() WHERE id = $1`, [row.id]);
      const refreshToken = await this.newRefresh(c, row.account_id, row.family_id, userAgent);
      return { ok: true as const, accountId: row.account_id as string, familyId: row.family_id as string, refreshToken: refreshToken.token };
    });
    if (!outcome.ok) throw invalidSession();
    return { accessToken: await this.tokens.signAccess(outcome.accountId, outcome.familyId), refreshToken: outcome.refreshToken, expiresIn: this.config.auth.accessTtlSeconds };
  }

  /** Ends the sign-in this token belongs to. Always answers the same, whether or not the token was known. */
  async logout(token: string) {
    await this.db.query(
      `UPDATE refresh_tokens SET revoked_at = now()
        WHERE revoked_at IS NULL AND family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`,
      [hashToken(token)],
    );
    return { ok: true };
  }

  async changePassword(user: AuthUser, input: { currentPassword: string; newPassword: string }) {
    const row = (await this.db.query('SELECT password_hash FROM accounts WHERE id = $1', [user.id])).rows[0];
    if (!row?.password_hash || !(await verifyPassword(input.currentPassword, row.password_hash))) {
      throw new BadRequestException({ message: 'The current password is not correct.', problems: [{ field: 'currentPassword', message: 'is not correct' }] });
    }
    await refuseReusedPassword(this.db, user.id, input.newPassword);
    const hash = await hashPassword(input.newPassword);
    await this.db.tx(async (c) => {
      await rememberPassword(c, user.id);
      await c.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [user.id, hash]);
      // Every other device is signed out.
      await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [user.id]);
      await this.audit(c, user.id, AUDIT.PASSWORD_CHANGED);
    });
    return { ok: true };
  }
}
