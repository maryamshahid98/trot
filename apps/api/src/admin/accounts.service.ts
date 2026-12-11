import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type pg from 'pg';
import type { AuthUser } from '../auth/decorators.ts';
import { hashPassword } from '../auth/password.ts';
import { refuseReusedPassword, rememberPassword } from '../auth/password-history.ts';
import { writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { ACCOUNT_STATUS, ADMIN_PROBLEM, AUDIT, ENTITY, OCCURRENCE_STATUS, PG_ERROR, ROLE, ROLE_RANK } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { CreateAccount, CreateCustomer, IdParam, ListAccounts, RemoveAccount, SearchCustomers, ResetPassword, SetBranches, SetRole, SetStatus, UpdateAccount } from './accounts.schemas.ts';
import { pgConstraint, pgErrorCode } from '../common/errors.ts';
import { assertEmailFree } from '../riders/email-in-use.ts';
import { staffWelcome } from './staff-welcome.ts';

const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
const rank = (role: string): number => (ROLE_RANK as Record<string, number>)[role] ?? 0;
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const needReason = () => new BadRequestException({ message: 'A reason is required.', problems: [{ field: 'reason', message: 'is required' }] });
/** Only the columns that are safe to show. The password hash never leaves the database. */
const VIEW = `a.id, a.role, a.full_name AS "fullName", a.email, a.phone, a.status, a.locale,
  (a.locked_until IS NOT NULL AND a.locked_until > now()) AS "temporarilyLocked",
  coalesce(array(SELECT ab.branch_id::text FROM account_branches ab WHERE ab.account_id = a.id AND ab.branch_id = ANY($1::uuid[]) ORDER BY 1), '{}') AS "branchIds"`;
/** A person is visible to you only if they work (or belong) in one of your branches. */
const VISIBLE = `EXISTS (SELECT 1 FROM account_branches ab WHERE ab.account_id = a.id AND ab.branch_id = ANY($1::uuid[]))`;

type Target = { id: string; role: string; status: string; fullName: string | null; branchId: string };

@Injectable()
export class AccountsService {
  constructor(@Inject(DbService) private readonly db: DbService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Loads and locks one visible account. Someone outside your branches simply does not exist for you. */
  private async target(c: pg.PoolClient, id: string, user: AuthUser): Promise<Target> {
    const t = (
      await c.query(`SELECT a.id, a.role, a.status, a.full_name AS "fullName",
              (SELECT ab.branch_id::text FROM account_branches ab WHERE ab.account_id = a.id AND ab.branch_id = ANY($1::uuid[]) ORDER BY 1 LIMIT 1) AS "branchId" FROM accounts a WHERE a.id = $2 AND ${VISIBLE} FOR UPDATE OF a`, [user.branchIds, id])
    ).rows[0] as Target | undefined;
    if (!t) throw new NotFoundException(problem('Account not found.', ADMIN_PROBLEM.ACCOUNT_NOT_FOUND));
    return t;
  }
  private outranks(user: AuthUser, t: Target) {
    if (t.id === user.id) throw new ForbiddenException(problem('You cannot do this to your own account.', ADMIN_PROBLEM.CANNOT_ACT_ON_SELF));
    if (rank(t.role) >= rank(user.title ?? user.role)) throw new ForbiddenException(problem('You can only manage people ranked below you.', ADMIN_PROBLEM.ROLE_TOO_HIGH));
  }
  private notDeleted(t: Target) {
    if (t.status === ACCOUNT_STATUS.DELETED) throw new ConflictException(problem('This account has been deleted.', ADMIN_PROBLEM.ACCOUNT_DELETED));
  }
  private commonBranch(user: AuthUser, others: string[]): string {
    return others.find((b) => user.branchIds.includes(b)) ?? user.branchIds[0];
  }
  private requireStaff(t: Target) {
    if (rank(t.role) < 1) throw new UnprocessableEntityException(problem('This is a customer account, not a staff account.', ADMIN_PROBLEM.NOT_STAFF));
  }
  /** A coach with classes still ahead cannot be moved away from them. */
  private async coachBusy(c: pg.PoolClient, coachId: string, branchId?: string): Promise<boolean> {
    // Classes are branch data. This transaction has no scope, so look through the coach's own branches (or the one named).
    const look = async () =>
      c.query(
        `SELECT 1 FROM occurrences WHERE coach_id = $1 AND status <> $2 AND upper(during) > now() AND ($3::uuid IS NULL OR branch_id = $3) LIMIT 1`,
        [coachId, OCCURRENCE_STATUS.CANCELLED, branchId ?? null],
      );
    const r = branchId ? await this.db.withBranches(c, [branchId], look) : await this.db.withAccountBranches(c, coachId, look);
    return (r.rowCount ?? 0) > 0;
  }
  private async revokeSessions(c: pg.PoolClient, accountId: string) {
    await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [accountId]);
  }
  private conflictFrom(e: unknown): never {
    if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) {
      const phone = String(pgConstraint(e) ?? '').includes('phone');
      throw new ConflictException(phone ? problem('That phone number is already used by another account.', ADMIN_PROBLEM.PHONE_TAKEN) : problem('That email is already used by another account.', ADMIN_PROBLEM.EMAIL_TAKEN));
    }
    throw e;
  }

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListAccounts, query);
    if (q.branchId && !user.branchIds.includes(q.branchId)) throw new ForbiddenException('You do not work in that branch.');
    const branches = q.branchId ? [q.branchId] : user.branchIds;
    const where = `${VISIBLE} ${q.staff === 'true' ? "AND a.role <> 'customer'" : ''} AND ($2::account_role IS NULL OR a.role = $2) AND ($3::text IS NULL OR a.status = $3) AND ($3::text IS NOT NULL OR a.status <> 'deleted')
        AND ($4::text IS NULL OR unaccent(a.full_name) ILIKE unaccent($4) ESCAPE '\\' OR unaccent(a.email) ILIKE unaccent($4) ESCAPE '\\' OR unaccent(a.phone) ILIKE unaccent($4) ESCAPE '\\')`;
    const params = [branches, q.role ?? null, q.status ?? null, q.q ? likePattern(q.q) : null];
    const total = Number((await this.db.query(`SELECT count(*) AS n FROM accounts a WHERE ${where}`, params)).rows[0].n);
    const rows = (await this.db.query(`SELECT ${VIEW} FROM accounts a WHERE ${where} ORDER BY a.full_name NULLS LAST, a.id LIMIT $5 OFFSET $6`, [...params, q.limit, q.offset])).rows;
    return { total, accounts: rows };
  }

  async get(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const r = (await this.db.query(`SELECT ${VIEW} FROM accounts a WHERE a.id = $2 AND ${VISIBLE}`, [user.branchIds, id])).rows[0];
    if (!r) throw new NotFoundException(problem('Account not found.', ADMIN_PROBLEM.ACCOUNT_NOT_FOUND));
    return r;
  }

  /** Guardians and customers of one branch, each with the riders they look after (BKG-012). */
  async searchCustomers(query: unknown, user: AuthUser) {
    const q = parse(SearchCustomers, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => ({
      customers: (
        await c.query(
          `SELECT a.id, a.full_name AS "fullName", a.email, a.phone,
                  coalesce((SELECT json_agg(json_build_object('id', r.id, 'fullName', r.full_name, 'level', r.level, 'status', r.status) ORDER BY r.full_name)
                              FROM riders r WHERE r.branch_id = $1 AND (r.account_id = a.id OR EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = r.id AND g.guardian_account_id = a.id))), '[]') AS riders
             FROM accounts a JOIN account_branches ab ON ab.account_id = a.id AND ab.branch_id = $1
            WHERE a.role = $2 AND a.status = $3 AND (unaccent(a.full_name) ILIKE unaccent($4) ESCAPE '\\' OR unaccent(a.email) ILIKE unaccent($4) ESCAPE '\\' OR unaccent(a.phone) ILIKE unaccent($4) ESCAPE '\\')
            ORDER BY a.full_name, a.id LIMIT 10`,
          [branchId, ROLE.CUSTOMER, ACCOUNT_STATUS.ACTIVE, likePattern(q.q)],
        )
      ).rows,
    }));
  }

  /** A rider's email counts too, and riders are only visible within the caller's branches. */
  private async emailFree(email: string, user: AuthUser, accountId?: string) {
    await this.db.scoped({ branchIds: user.branchIds, role: user.role }, (c) => assertEmailFree(c, email, { accountIds: [accountId] }));
  }

  async createCustomer(body: unknown, user: AuthUser) {
    const b = parse(CreateCustomer, body);
    const branchId = branchFor(b.branchId, user);
    if (b.email) await this.emailFree(b.email, user);
    try {
      return await this.db.tx(async (c) => {
        if (b.email && (await c.query(`SELECT 1 FROM accounts WHERE lower(email) = $1`, [b.email])).rowCount) throw new ConflictException(problem('That email is already used by another account.', ADMIN_PROBLEM.EMAIL_TAKEN));
        const id: string = (await c.query(`INSERT INTO accounts (role, full_name, email, phone) VALUES ($1,$2,$3,$4) RETURNING id`, [ROLE.CUSTOMER, b.fullName, b.email ?? null, b.phone ?? null])).rows[0].id;
        await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, branchId]);
        await writeAudit(c, user, branchId, AUDIT.ACCOUNT_CREATE, ENTITY.ACCOUNT, id, { role: ROLE.CUSTOMER, branchIds: [branchId] });
        return { id };
      });
    } catch (e) {
      return this.conflictFrom(e);
    }
  }

  async create(body: unknown, user: AuthUser) {
    const b = parse(CreateAccount, body);
    if (rank(b.role) >= rank(user.title ?? user.role)) throw new ForbiddenException(problem('You cannot give a role as high as your own.', ADMIN_PROBLEM.ROLE_TOO_HIGH));
    if (!b.branchIds.every((x) => user.branchIds.includes(x))) throw new ForbiddenException('You do not work in one of those branches.');
    await this.emailFree(b.email, user);
    const hash = await hashPassword(b.password);
    let made: { id: string };
    try {
      made = await this.db.tx(async (c) => {
        if ((await c.query(`SELECT 1 FROM accounts WHERE lower(email) = $1`, [b.email])).rowCount) throw new ConflictException(problem('That email is already used by another account.', ADMIN_PROBLEM.EMAIL_TAKEN));
        const id: string = (
          await c.query(`INSERT INTO accounts (role, full_name, email, phone, password_hash, locale) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [b.role, b.fullName, b.email, b.phone ?? null, hash, b.locale])
        ).rows[0].id;
        for (const br of b.branchIds) await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, br]);
        await writeAudit(c, user, b.branchIds[0], AUDIT.ACCOUNT_CREATE, ENTITY.ACCOUNT, id, { role: b.role, branchIds: b.branchIds });
        return { id };
      });
    } catch (e) {
      return this.conflictFrom(e);
    }
    await this.db.scoped({ branchIds: b.branchIds, role: user.role }, (c) => staffWelcome(c, b.branchIds[0], made.id, b.role, this.config.http.webUrl));
    return made;
  }

  async update(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b: Record<string, unknown> = parse(UpdateAccount, body);
    if (typeof b.email === 'string') await this.emailFree(b.email, user, id);
    try {
      await this.db.tx(async (c) => {
        const t = await this.target(c, id, user);
        this.notDeleted(t);
        if (t.id !== user.id && rank(t.role) >= rank(user.title ?? user.role)) throw new ForbiddenException(problem('You can only manage people ranked below you.', ADMIN_PROBLEM.ROLE_TOO_HIGH));
        if ('email' in b && (await c.query(`SELECT 1 FROM accounts WHERE lower(email) = $1 AND id <> $2`, [b.email, id])).rowCount) {
          throw new ConflictException(problem('That email is already used by another account.', ADMIN_PROBLEM.EMAIL_TAKEN));
        }
        const columns = { fullName: 'full_name', email: 'email', phone: 'phone', locale: 'locale' } as const;
        const sets: string[] = [];
        const params: unknown[] = [id];
        for (const key of Object.keys(columns) as (keyof typeof columns)[]) {
          if (!(key in b)) continue;
          params.push(b[key]);
          sets.push(`${columns[key]} = $${params.length}`);
        }
        const before = (await c.query(`SELECT full_name AS "fullName", email, phone, locale FROM accounts WHERE id = $1`, [id])).rows[0] as Record<string, unknown>;
        await c.query(`UPDATE accounts SET ${sets.join(', ')} WHERE id = $1`, params);
        // What really changed, with the old and the new value, so the log can answer "who renamed whom, and from what".
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const key of Object.keys(columns)) if (key in b && b[key] !== before[key]) changes[key] = { from: before[key] ?? null, to: b[key] ?? null };
        await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_UPDATE, ENTITY.ACCOUNT, id, { changes });
      });
    } catch (e) {
      this.conflictFrom(e);
    }
    return this.get(id, user);
  }

  async setRole(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetRole, body);
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      this.requireStaff(t);
      if (rank(b.role) >= rank(user.title ?? user.role)) throw new ForbiddenException(problem('You cannot give a role as high as your own.', ADMIN_PROBLEM.ROLE_TOO_HIGH));
      if (t.role === b.role) throw new ConflictException(problem(`They are already ${b.role}.`, ADMIN_PROBLEM.SAME_VALUE));
      if (t.role === ROLE.COACH && (await this.coachBusy(c, id))) {
        throw new ConflictException(problem('This coach still has classes ahead. Move or cancel them first.', ADMIN_PROBLEM.COACH_HAS_CLASSES));
      }
      await c.query(`UPDATE accounts SET role = $2 WHERE id = $1`, [id, b.role]);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_ROLE, ENTITY.ACCOUNT, id, { from: t.role, to: b.role, reason: b.reason ?? null });
      return { id, role: b.role };
    });
  }

  /** Locking ends every sign-in at once. Unlocking also clears the failed-password counter. */
  async setStatus(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetStatus, body);
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      if (t.status === b.status) throw new ConflictException(problem(`The account is already ${b.status}.`, ADMIN_PROBLEM.SAME_VALUE));
      if (b.status === ACCOUNT_STATUS.LOCKED && !b.reason) throw needReason();
      await c.query(`UPDATE accounts SET status = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [id, b.status]);
      if (b.status === ACCOUNT_STATUS.LOCKED) await this.revokeSessions(c, id);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_STATUS, ENTITY.ACCOUNT, id, { from: t.status, to: b.status, reason: b.reason ?? null });
      return { id, status: b.status };
    });
  }

  /**
   * What stops a coach being removed: the sessions still ahead of them, with how many riders are booked in each.
   * A ride that sits in a slot is listed once, by its slot, because the slot is what is moved or cancelled.
   */
  async upcoming(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.requireStaff(t);
      const rows = (
        await this.db.withAccountBranches(c, id, () =>
          c.query(
            `WITH mine AS (
               SELECT coalesce(o.slot_id, o.id) AS key, (o.slot_id IS NOT NULL) AS in_slot, o.title, o.arena_id, a.name AS arena, o.during
                 FROM occurrences o LEFT JOIN arenas a ON a.id = o.arena_id
                WHERE o.coach_id = $1 AND o.status <> $2 AND upper(o.during) > now()),
             g AS (
               SELECT key, bool_or(in_slot) AS in_slot, arena_id, min(title) AS title, min(arena) AS arena, min(lower(during)) AS starts, max(upper(during)) AS ends
                 FROM mine GROUP BY key, arena_id)
             SELECT g.key AS id, g.in_slot AS "inSlot", g.title, g.arena AS "arenaName",
                    (extract(epoch FROM g.starts) * 1000)::float8 AS "startsAt", (extract(epoch FROM g.ends) * 1000)::float8 AS "endsAt",
                    (SELECT count(*) FROM bookings b JOIN occurrences x ON x.id = b.occurrence_id
                      WHERE coalesce(x.slot_id, x.id) = g.key AND b.status IN ('pending_office_payment','confirmed','checked_in'))::int AS booked,
                    -- Only coaches who work in this arena and are not already teaching then.
                    ARRAY(SELECT k.id::text FROM arena_coaches ac JOIN accounts k ON k.id = ac.coach_id AND k.status = 'active' AND k.id <> $1
                           WHERE ac.arena_id = g.arena_id
                             AND NOT EXISTS (SELECT 1 FROM occurrences y WHERE y.coach_id = k.id AND y.status <> $2 AND y.during && tstzrange(g.starts, g.ends))
                           ORDER BY k.full_name) AS "coachIds"
               FROM g ORDER BY g.starts LIMIT 201`,
            [id, OCCURRENCE_STATUS.CANCELLED],
          ),
        )
      ).rows;
      // The arenas they will be taken off when removed, and whether nobody else would be left there.
      const arenas = (
        await this.db.withAccountBranches(c, id, () =>
          c.query(
            `SELECT a.name, NOT EXISTS (SELECT 1 FROM arena_coaches o JOIN accounts k ON k.id = o.coach_id AND k.status = 'active' WHERE o.arena_id = a.id AND o.coach_id <> $1) AS alone
               FROM arena_coaches ac JOIN arenas a ON a.id = ac.arena_id WHERE ac.coach_id = $1 AND a.removed_at IS NULL ORDER BY a.name`,
            [id],
          ),
        )
      ).rows;
      // One more than the cap is read, only to know whether the list was cut short.
      return { items: rows.slice(0, 200), more: rows.length > 200, arenas };
    });
  }

  /**
   * Removing a staff member is a soft delete: the account and its history stay (receipts, attendance, the audit log keep the name),
   * but they cannot sign in, and they are left out of the lists and pickers. The email stays theirs, so nobody else can take it.
   */
  async remove(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(RemoveAccount, body ?? {});
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.requireStaff(t);
      if (t.status === ACCOUNT_STATUS.DELETED) throw new ConflictException(problem('This person is already removed.', ADMIN_PROBLEM.SAME_VALUE));
      if (t.role === ROLE.COACH && (await this.coachBusy(c, id))) {
        throw new ConflictException(problem('This coach still has classes ahead. Move or cancel them first.', ADMIN_PROBLEM.COACH_HAS_CLASSES));
      }
      await c.query(`UPDATE accounts SET status = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [id, ACCOUNT_STATUS.DELETED]);
      // Look again now the account is closed, so a class added while this ran is not missed.
      if (t.role === ROLE.COACH && (await this.coachBusy(c, id))) {
        throw new ConflictException(problem('This coach still has classes ahead. Move or cancel them first.', ADMIN_PROBLEM.COACH_HAS_CLASSES));
      }
      await this.revokeSessions(c, id);
      // They stop being a coach of any arena, so no arena list, picker or free time still counts them. Restoring does not put them back.
      const arenas = (await this.db.withAccountBranches(c, id, () => c.query(`DELETE FROM arena_coaches WHERE coach_id = $1 RETURNING arena_id`, [id]))).rows.map((r) => r.arena_id as string);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_STATUS, ENTITY.ACCOUNT, id, { from: t.status, to: ACCOUNT_STATUS.DELETED, reason: b.reason ?? null, ...(arenas.length ? { leftArenas: arenas } : {}) });
      return { id, status: ACCOUNT_STATUS.DELETED };
    });
  }

  /** Brings a removed staff member back, active again with the same role and history. */
  async restore(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.requireStaff(t);
      if (t.status !== ACCOUNT_STATUS.DELETED) throw new ConflictException(problem('This person is not removed.', ADMIN_PROBLEM.SAME_VALUE));
      await c.query(`UPDATE accounts SET status = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [id, ACCOUNT_STATUS.ACTIVE]);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_STATUS, ENTITY.ACCOUNT, id, { from: t.status, to: ACCOUNT_STATUS.ACTIVE, reason: 'restored' });
      return { id, status: ACCOUNT_STATUS.ACTIVE };
    });
  }

  /** Lifts the short lockout after too many wrong passwords. */
  async unlock(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      await c.query(`UPDATE accounts SET failed_logins = 0, locked_until = NULL WHERE id = $1`, [id]);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_UNLOCK, ENTITY.ACCOUNT, id, {});
      return { id, unlocked: true };
    });
  }

  /**
   * A manager or owner removes a colleague's two-step sign-in, for someone who has lost their phone AND their recovery codes. Their sign-ins end.
   * If their role must use two-step sign-in they have to set it up again before doing anything else.
   */
  async resetMfa(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      this.requireStaff(t);
      await c.query(`DELETE FROM mfa_recovery_codes WHERE account_id = $1`, [id]);
      await c.query(`DELETE FROM account_mfa WHERE account_id = $1`, [id]);
      await this.revokeSessions(c, id);
      await writeAudit(c, user, t.branchId, AUDIT.MFA_RESET, ENTITY.ACCOUNT, id, {});
      return { id, mfaReset: true };
    });
  }

  /** A manager sets a new password for a staff member who is locked out. Every sign-in of theirs ends. */
  async resetPassword(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(ResetPassword, body);
    const hash = await hashPassword(b.newPassword);
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      this.requireStaff(t);
      await refuseReusedPassword(c, id, b.newPassword);
      await rememberPassword(c, id);
      await c.query(`UPDATE accounts SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [id, hash]);
      await this.revokeSessions(c, id);
      await writeAudit(c, user, t.branchId, AUDIT.ACCOUNT_PASSWORD_RESET, ENTITY.ACCOUNT, id, {}); // never the password
      return { id, reset: true };
    });
  }

  /**
   * Sets which of YOUR branches this person works in. Branches you do not manage are left exactly as they are,
   * so one manager cannot strip a colleague's access somewhere else.
   */
  async setBranches(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetBranches, body);
    if (!b.branchIds.every((x) => user.branchIds.includes(x))) throw new ForbiddenException('You do not work in one of those branches.');
    return this.db.tx(async (c) => {
      const t = await this.target(c, id, user);
      this.outranks(user, t);
      this.notDeleted(t);
      this.requireStaff(t);
      const current: string[] = (await c.query(`SELECT branch_id::text AS b FROM account_branches WHERE account_id = $1`, [id])).rows.map((r) => r.b);
      const mine = current.filter((x) => user.branchIds.includes(x));
      const removed = mine.filter((x) => !b.branchIds.includes(x));
      const added = b.branchIds.filter((x) => !current.includes(x));
      if (t.role === ROLE.COACH) {
        for (const br of removed) if (await this.coachBusy(c, id, br)) throw new ConflictException(problem('This coach still has classes ahead in a branch you are removing.', ADMIN_PROBLEM.COACH_HAS_CLASSES));
      }
      for (const br of removed) await c.query(`DELETE FROM account_branches WHERE account_id = $1 AND branch_id = $2`, [id, br]);
      for (const br of added) await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, br]);
      await writeAudit(c, user, this.commonBranch(user, b.branchIds), AUDIT.ACCOUNT_BRANCHES, ENTITY.ACCOUNT, id, { added, removed });
      return { id, branchIds: (await c.query(`SELECT branch_id::text AS b FROM account_branches WHERE account_id = $1 AND branch_id = ANY($2::uuid[]) ORDER BY 1`, [id, user.branchIds])).rows.map((r) => r.b) };
    });
  }
}
