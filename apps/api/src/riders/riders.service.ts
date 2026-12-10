import { onlineAccount } from './online-account.ts';
import { assertEmailFree } from './email-in-use.ts';
import { emailChanging, welcome } from './welcome.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { loadPolicy } from '../common/policy.ts';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { AuthUser } from '../auth/decorators.ts';
import { OWNS_RIDER, writeAudit } from '../common/audit.ts';
import { branchFor } from '../common/branch.ts';
import { parse } from '../common/validate.ts';
import { ACCOUNT_STATUS, AUDIT, ENTITY, PG_ERROR, RELATION, RIDER_PROBLEM, RIDER_STATUS, ROLE } from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import {
  AddGuardian, CreateFamily, CreateRider, LoginEmail, RiderDirectory, SaveAccount, SetLogin, GuardianParams, IdParam, ListRiders, LevelPreview, SetLevel, SetStatus, UpdateGuardian, UpdateRiderCustomer, UpdateRiderStaff,
} from './riders.schemas.ts';
import { pgErrorCode } from '../common/errors.ts';
import type { Tx } from '../common/sql.ts';
import { NO_MEDICAL } from '../auth/titles.ts';
import { cancelForLevelChange, ridesAhead } from './level-change.ts';

const isCustomer = (u: AuthUser) => u.role === ROLE.CUSTOMER;
const problem = (message: string, code: string) => ({ message, problems: [{ code, message }] });
const ageOn = (dob: string) => {
  const d = new Date(`${dob}T00:00:00Z`);
  const n = new Date();
  let a = n.getUTCFullYear() - d.getUTCFullYear();
  if (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate())) a--;
  return a;
};

/** Columns a caller may see on one rider. Medical details only go to the family and the front desk. */
const DETAIL = `r.id, r.branch_id AS "branchId", r.account_id AS "accountId", r.full_name AS "fullName",
  (SELECT ac.login_allowed FROM accounts ac WHERE ac.id = r.account_id) AS "loginAllowed", (SELECT ac.email FROM accounts ac WHERE ac.id = r.account_id) AS "loginEmail",
  to_char(r.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", r.level, r.status, r.is_walk_in AS "isWalkIn",
  r.medical_notes AS "medicalNotes", r.allergies, r.emergency_contact AS "emergencyContact", r.created_at AS "createdAt",
  r.height_cm AS "heightCm", r.weight_kg AS "weightKg", r.riding_experience AS "ridingExperience", r.preferences, r.restrictions, r.phone, r.email,
  to_char(r.restricted_from, 'YYYY-MM-DD') AS "restrictedFrom", to_char(r.restricted_until, 'YYYY-MM-DD') AS "restrictedUntil"`;
/** Request field -> column for the details above. Only these names ever reach the SQL. */
const ABOUT: Record<string, string> = { heightCm: 'height_cm', weightKg: 'weight_kg', ridingExperience: 'riding_experience', preferences: 'preferences', restrictions: 'restrictions', phone: 'phone', email: 'email' };
const SUMMARY = `r.id, r.full_name AS "fullName", to_char(r.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", r.level, r.status, r.is_walk_in AS "isWalkIn", r.created_at AS "createdAt"`;

/** Escapes % and _ so a search for "50%" finds "50%", not everything. */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

@Injectable()
export class RidersService {
  constructor(@Inject(DbService) private readonly db: DbService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Finds one rider the caller may see. A customer only ever finds their own riders and wards; anything else looks like it does not exist. */
  private async load(c: Tx, id: string, user: AuthUser, columns = DETAIL, lock = false) {
    const r = (
      await c.query(`SELECT ${columns} FROM riders r WHERE r.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})${lock ? ' FOR UPDATE OF r' : ''}`, [id, isCustomer(user), user.id])
    ).rows[0];
    if (!r) throw new NotFoundException('Rider not found.');
    return r;
  }

  async create(body: unknown, user: AuthUser) {
    const b = parse(CreateRider, body);
    const branchId = branchFor(b.branchId, user);
    const customer = isCustomer(user);
    const age = ageOn(b.dateOfBirth);
    if (customer && (b.guardianAccountId || b.isWalkIn || b.parent || b.level || b.allowLogin !== undefined)) throw new ForbiddenException('Only staff can set that.');
    if (customer && !b.relation) {
      throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: 'relation', message: 'say whether this is you (self) or a child you guard (ward)' }] });
    }

    // A walk-in adult has no account to reach them by, so the desk records how to (CUS-009).
    if (!customer && b.isWalkIn && age >= 18 && !b.phone && !b.email && !b.emergencyContact && !b.guardianAccountId) {
      throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: 'phone', message: 'give a phone number or an email for a walk-in rider' }] });
    }
    try {
      return await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
        let accountId: string | null = null;
        let guardianId: string | undefined = b.guardianAccountId;
        let status: string = RIDER_STATUS.ACTIVE; // a rider added by staff has been seen in person

        if (customer) {
          status = RIDER_STATUS.PENDING_REVIEW;
          if (b.relation === RELATION.SELF) {
            if (age < 18) throw new UnprocessableEntityException(problem('A rider under 18 must be added by a parent or guardian.', RIDER_PROBLEM.CHILD_NEEDS_GUARDIAN));
            const has = await c.query(`SELECT 1 FROM riders WHERE account_id = $1`, [user.id]);
            if (has.rowCount) throw new ConflictException(problem('You already have a rider profile.', RIDER_PROBLEM.ALREADY_HAS_PROFILE));
            accountId = user.id;
          } else {
            if (age >= 18) throw new UnprocessableEntityException(problem('An adult rider needs their own account.', RIDER_PROBLEM.ADULT_NEEDS_OWN_ACCOUNT));
            guardianId = user.id;
          }
        } else if (guardianId) {
          const ok = await c.query(
            `SELECT 1 FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE a.id = $1 AND ab.branch_id = $2 AND a.role = $3 AND a.status = $4`,
            [guardianId, branchId, ROLE.CUSTOMER, ACCOUNT_STATUS.ACTIVE],
          );
          if (!ok.rowCount) throw new UnprocessableEntityException(problem('That guardian is not a customer of this branch.', RIDER_PROBLEM.GUARDIAN_NOT_ELIGIBLE));
        }

        // An email already registered cannot register anybody again. A child may carry their own parent's.
        if (b.parent?.email) await assertEmailFree(c, b.parent.email, {}, { hint: ' To add a child, choose Existing parent.', registering: true });
        if (b.email) await assertEmailFree(c, b.email, { accountIds: [customer ? user.id : guardianId] }, { named: !customer, registering: true });

        // An email given at the desk is all it takes to use the website: a child's parent, or an adult rider themselves.
        let emergency = b.emergencyContact;
        if (!customer && b.parent) {
          if (age >= 18) throw new UnprocessableEntityException(problem('A parent is recorded only for a rider under 18.', RIDER_PROBLEM.ADULT_NEEDS_OWN_ACCOUNT));
          guardianId = await onlineAccount(c, branchId, b.parent, user);
          if (!emergency && b.parent.phone) emergency = { name: b.parent.name, phone: b.parent.phone };
        } else if (!customer && !guardianId && age >= 18 && b.email) {
          const own = await onlineAccount(c, branchId, { email: b.email, name: b.fullName, phone: b.phone, allowLogin: b.allowLogin }, user);
          accountId = own;
        }

        if (!customer && !b.confirmDuplicate) await this.noDuplicate(c, branchId, b.fullName, b.dateOfBirth);
        const id = await this.insertRider(c, user, branchId, { ...b, accountId, guardianId, status, isWalkIn: !customer && !!b.isWalkIn, emergency, relation: b.relation ?? null });
        for (const account of [accountId, guardianId]) if (!customer && account) await welcome(c, branchId, account, this.config.http.webUrl);
        return { id, status };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) throw new ConflictException(problem('You already have a rider profile.', RIDER_PROBLEM.ALREADY_HAS_PROFILE));
      if (pgErrorCode(e) === PG_ERROR.INSUFFICIENT_PRIVILEGE) throw new ForbiddenException('That is outside the branches you may work in.');
      throw e;
    }
  }

  private async noDuplicate(c: Tx, branchId: string, fullName: string, dateOfBirth: string) {
    const same = await c.query(
      `SELECT 1 FROM riders WHERE branch_id = $1 AND anonymised_at IS NULL AND lower(btrim(full_name)) = lower($2) AND date_of_birth = $3 LIMIT 1`,
      [branchId, fullName, dateOfBirth],
    );
    if (same.rowCount) throw new ConflictException(problem(`A rider named ${fullName} with this date of birth already exists. Check the list, or confirm that this is a different person.`, 'DUPLICATE_RIDER'));
  }

  private async insertRider(c: Tx, user: AuthUser, branchId: string, r: {
    fullName: string; dateOfBirth: string; status: string; accountId: string | null; guardianId?: string; isWalkIn?: boolean; level?: string;
    medicalNotes?: string; allergies?: string; emergency?: unknown; relation?: string | null;
  } & Record<string, unknown>): Promise<string> {
    const level = r.level ?? 'beginner';
    const id: string = (
      await c.query(
        `INSERT INTO riders (branch_id, account_id, full_name, date_of_birth, status, is_walk_in, medical_notes, allergies, emergency_contact, level)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id`,
        [branchId, r.accountId, r.fullName, r.dateOfBirth, r.status, !!r.isWalkIn, r.medicalNotes ?? null, r.allergies ?? null, r.emergency ? JSON.stringify(r.emergency) : null, level],
      )
    ).rows[0].id;
    const given = Object.keys(ABOUT).filter((k) => r[k] !== undefined);
    if (given.length) await c.query(`UPDATE riders SET ${given.map((k, i) => `${ABOUT[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...given.map((k) => r[k])]);
    if (r.guardianId) await c.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id) VALUES ($1,$2)`, [r.guardianId, id]);
    await c.query(`INSERT INTO rider_level_history (branch_id, rider_id, from_level, to_level, reason, changed_by, note) VALUES ($1,$2,NULL,$3,'initial',$4,'New rider')`, [branchId, id, level, user.id]);
    await writeAudit(c, user, branchId, AUDIT.RIDER_CREATE, ENTITY.RIDER, id, { status: r.status, relation: r.relation ?? null });
    return id;
  }

  /** A parent with their children, all saved or none. The parent is a rider only if they ride. */
  async createFamily(body: unknown, user: AuthUser) {
    const b = parse(CreateFamily, body);
    const branchId = branchFor(b.branchId, user);
    if (b.children.some((k) => ageOn(k.dateOfBirth) >= 18)) throw new UnprocessableEntityException(problem('Anyone 18 or older needs their own account as an adult rider.', RIDER_PROBLEM.ADULT_NEEDS_OWN_ACCOUNT));
    if (b.parentRides && ageOn(b.parentRides.dateOfBirth) < 18) throw new UnprocessableEntityException(problem('A parent who rides must be 18 or older.', RIDER_PROBLEM.CHILD_NEEDS_GUARDIAN));
    try {
      return await this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
        let parentId: string;
        if ('accountId' in b.parent) {
          const ok = await c.query(
            `SELECT 1 FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE a.id = $1 AND ab.branch_id = $2 AND a.role = $3 AND a.status = $4`,
            [b.parent.accountId, branchId, ROLE.CUSTOMER, ACCOUNT_STATUS.ACTIVE],
          );
          if (!ok.rowCount) throw new UnprocessableEntityException(problem('That parent is not a customer of this branch.', RIDER_PROBLEM.GUARDIAN_NOT_ELIGIBLE));
          parentId = b.parent.accountId;
        } else {
          if (b.parent.email) await assertEmailFree(c, b.parent.email, {}, { hint: ' To add a child, choose Existing parent.', registering: true });
          parentId = await onlineAccount(c, branchId, b.parent, user);
        }
        const p = (await c.query(`SELECT full_name AS name, phone, email FROM accounts WHERE id = $1`, [parentId])).rows[0] as { name: string; phone: string | null; email: string | null };
        const emergency = p.phone ? { name: p.name, phone: p.phone } : null;

        const ids: string[] = [];
        for (const kid of b.children) {
          if (!b.confirmDuplicate) await this.noDuplicate(c, branchId, kid.fullName, kid.dateOfBirth);
          ids.push(await this.insertRider(c, user, branchId, { ...kid, accountId: null, guardianId: parentId, status: RIDER_STATUS.ACTIVE, emergency }));
        }
        if (b.parentRides) {
          if ((await c.query(`SELECT 1 FROM riders WHERE account_id = $1`, [parentId])).rowCount) throw new ConflictException(problem('This parent already has a rider profile.', RIDER_PROBLEM.ALREADY_HAS_PROFILE));
          if (!b.confirmDuplicate) await this.noDuplicate(c, branchId, p.name, b.parentRides.dateOfBirth);
          ids.push(await this.insertRider(c, user, branchId, {
            ...b.parentRides, fullName: p.name, accountId: parentId, status: RIDER_STATUS.ACTIVE, ...(p.phone ? { phone: p.phone } : {}), ...(p.email ? { email: p.email } : {}),
          }));
        }
        await welcome(c, branchId, parentId, this.config.http.webUrl);
        return { parentId, riderIds: ids };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.INSUFFICIENT_PRIVILEGE) throw new ForbiddenException('That is outside the branches you may work in.');
      throw e;
    }
  }

  /** Allow Login Credentials for the rider's own account or a parent's. Turning it off also ends their sign-ins. */
  async setLogin(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SetLogin, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId"');
      const theirs = await c.query(
        `SELECT a.email FROM accounts a WHERE a.id = $2 AND a.role = $3 AND (a.id = (SELECT account_id FROM riders WHERE id = $1) OR EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = $1 AND g.guardian_account_id = a.id))`,
        [id, b.accountId, ROLE.CUSTOMER],
      );
      if (!theirs.rowCount) throw new NotFoundException('That account does not belong to this rider.');
      if (b.allowLogin && !theirs.rows[0].email) throw new UnprocessableEntityException(problem('Add an email first: it is needed to sign in online.', 'EMAIL_NEEDED'));
      await c.query(`UPDATE accounts SET login_allowed = $2 WHERE id = $1`, [b.accountId, b.allowLogin]);
      await writeAudit(c, user, r.branchId, AUDIT.RIDER_UPDATE, ENTITY.RIDER, id, { allowLogin: b.allowLogin });
      if (b.allowLogin) await welcome(c, r.branchId, b.accountId, this.config.http.webUrl);
      return { allowLogin: b.allowLogin };
    });
  }

  /** The account must be this rider's own or one of their guardians', and a customer's: staff accounts are never changed here. */
  private async familyAccount(c: Tx, riderId: string, accountId: string) {
    const a = (await c.query(
      `SELECT a.id, a.full_name AS name, a.email, a.phone, a.login_allowed AS login FROM accounts a
        WHERE a.id = $2 AND a.role = $3 AND (a.id = (SELECT account_id FROM riders WHERE id = $1) OR EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = $1 AND g.guardian_account_id = a.id))`,
      [riderId, accountId, ROLE.CUSTOMER],
    )).rows[0] as { id: string; name: string; email: string | null; phone: string | null; login: boolean } | undefined;
    if (!a) throw new NotFoundException('That account does not belong to this rider.');
    return a;
  }

  async sendLoginEmail(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(LoginEmail, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId"');
      const a = await this.familyAccount(c, id, b.accountId);
      if (!a.email || !a.login) throw new UnprocessableEntityException(problem('Allow login and add an email first.', 'EMAIL_NEEDED'));
      await welcome(c, r.branchId, a.id, this.config.http.webUrl, true);
      return { sent: true };
    });
  }

  /**
   * The desk corrects who is behind a rider: name, mobile number, email and whether they may sign in. A new email is the new sign-in:
   * the old address is told, and sign-ins and codes made with it end. Riders on the same account (a parent who rides) follow.
   */
  async saveAccount(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b = parse(SaveAccount, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, `r.id, r.branch_id AS "branchId", r.account_id AS "accountId", r.full_name AS "fullName", to_char(r.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth"`, true);
      const needEmail = () => new UnprocessableEntityException(problem('An email is needed to sign in online.', 'EMAIL_NEEDED'));

      if (!b.accountId) {
        if (r.accountId || ageOn(r.dateOfBirth) < 18) throw new ConflictException(problem('Choose the account to change.', 'ACCOUNT_NEEDED'));
        if (!b.email) {
          if (b.allowLogin) throw needEmail();
          return { accountId: null };
        }
        await assertEmailFree(c, b.email, { riderId: id });
        const made = await onlineAccount(c, r.branchId, { email: b.email, name: b.fullName ?? r.fullName, phone: b.phone, allowLogin: b.allowLogin ?? false }, user);
        await c.query(`UPDATE riders SET account_id = $2, is_walk_in = false, email = $3 WHERE id = $1`, [id, made, b.email]);
        await welcome(c, r.branchId, made, this.config.http.webUrl);
        return { accountId: made };
      }

      const a = await this.familyAccount(c, id, b.accountId);
      const name = b.fullName ?? a.name;
      const phone = b.phone === undefined ? a.phone : b.phone;
      const email = b.email === undefined ? a.email : b.email;
      const login = b.allowLogin ?? a.login;
      if (login && !email) throw needEmail();
      if (!email && !phone) throw new UnprocessableEntityException(problem('Keep a mobile number or an email.', 'CONTACT_NEEDED'));
      const changed = (email ?? '').toLowerCase() !== (a.email ?? '').toLowerCase();
      if (changed && email) await assertEmailFree(c, email, { riderId: id, accountIds: [a.id] });
      if (changed && a.email) {
        await emailChanging(c, r.branchId, a.id);
        await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [a.id]);
        await c.query(`DELETE FROM password_resets WHERE account_id = $1`, [a.id]);
      }
      await c.query(`UPDATE accounts SET full_name = $2, phone = $3, email = $4, login_allowed = $5 WHERE id = $1`, [a.id, name, phone, email, login]);
      await c.query(`UPDATE riders SET full_name = $2, phone = $3, email = $4 WHERE account_id = $1`, [a.id, name, phone, email]);
      // The emergency contact copied from the parent when their children were added follows the correction.
      if (a.phone && phone) {
        await c.query(
          `UPDATE riders w SET emergency_contact = w.emergency_contact || jsonb_build_object('name', $3::text, 'phone', $4::text)
             FROM guardian_riders g WHERE g.rider_id = w.id AND g.guardian_account_id = $1 AND w.emergency_contact->>'phone' = $2`,
          [a.id, a.phone, name, phone],
        );
      }
      await writeAudit(c, user, r.branchId, AUDIT.ACCOUNT_UPDATE, ENTITY.ACCOUNT, a.id, { fields: Object.keys(b).filter((k) => k !== 'accountId'), emailChanged: changed });
      // A new address, or login newly allowed, is told how to get in.
      if (login) await welcome(c, r.branchId, a.id, this.config.http.webUrl, changed);
      return { accountId: a.id };
    });
  }

  async mine(user: AuthUser) {
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const riders = (await c.query(`SELECT ${DETAIL} FROM riders r WHERE ${OWNS_RIDER('r', '$1')} ORDER BY r.created_at`, [user.id])).rows;
      // So the family's screens ask for documents only when the club does.
      const policy = user.branchIds[0] ? await loadPolicy(c, user.branchIds[0]) : undefined;
      return { riders, papersRequired: !policy || policy.requireMedicalForm || policy.requireWaiver };
    });
  }

  async list(query: unknown, user: AuthUser) {
    const q = parse(ListRiders, query);
    const branchId = branchFor(q.branchId, user);
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT ${SUMMARY}, count(*) OVER ()::int AS total FROM riders r
            WHERE r.branch_id = $1 AND r.anonymised_at IS NULL
              AND ($2::text IS NULL OR unaccent(r.full_name) ILIKE unaccent($2) ESCAPE '\\')
              AND ($3::rider_status IS NULL OR r.status = $3)
              AND ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM bookings k JOIN occurrences o ON o.id = k.occurrence_id WHERE k.rider_id = r.id AND o.coach_id = $6 AND k.status <> 'cancelled'))
            ORDER BY r.full_name, r.id LIMIT $4 OFFSET $5`,
          [branchId, q.q ? likePattern(q.q) : null, q.status ?? null, q.limit, q.offset, user.role === ROLE.COACH ? user.id : null],
        )
      ).rows;
      return { total: rows[0]?.total ?? 0, riders: rows.map(({ total: _total, ...r }) => r) };
    });
  }

  /**
   * Riders grouped by family. A parent is the account that looks after other riders; they are listed as a rider too only if they
   * ride. The search also matches a mobile number or email, the rider's own or the parent's.
   */
  async directory(query: unknown, user: AuthUser) {
    const q = parse(RiderDirectory, query);
    const branchId = branchFor(q.branchId, user);
    const digits = (q.q ?? '').replace(/[ ()+-]/g, '').replace(/^0+/, '');
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `WITH m AS (
             SELECT r.id, r.full_name, r.date_of_birth, r.level, r.status, r.is_walk_in, r.account_id, r.phone, r.email,
                    CASE WHEN EXISTS (SELECT 1 FROM guardian_riders g JOIN riders w ON w.id = g.rider_id WHERE g.guardian_account_id = r.account_id AND w.branch_id = $1 AND w.anonymised_at IS NULL)
                         THEN r.account_id
                         ELSE (SELECT g.guardian_account_id FROM guardian_riders g JOIN accounts p ON p.id = g.guardian_account_id WHERE g.rider_id = r.id ORDER BY g.is_primary DESC, p.full_name, p.id LIMIT 1)
                    END AS family
               FROM riders r WHERE r.branch_id = $1 AND r.anonymised_at IS NULL),
           hit AS (
             SELECT m.*, extract(year FROM age(m.date_of_birth))::int AS years, coalesce(m.family, m.id) AS key,
                    p.full_name AS p_name, p.phone AS p_phone, p.email AS p_email, p.login_allowed AS p_login,
                    o.phone AS o_phone, o.email AS o_email, o.login_allowed AS o_login
               FROM m LEFT JOIN accounts p ON p.id = m.family LEFT JOIN accounts o ON o.id = m.account_id
              WHERE ($2::rider_status IS NULL OR m.status = $2)
                AND ($3 = 'all' OR ($3 = 'parents' AND m.family IS NOT NULL)
                     OR ($3 = 'adults' AND extract(year FROM age(m.date_of_birth)) >= 18) OR ($3 = 'children' AND extract(year FROM age(m.date_of_birth)) < 18))
                AND ($4::text IS NULL
                     OR unaccent(m.full_name) ILIKE unaccent($4) ESCAPE '\\' OR unaccent(coalesce(p.full_name, '')) ILIKE unaccent($4) ESCAPE '\\'
                     OR coalesce(m.email, o.email, '') ILIKE $4 ESCAPE '\\' OR coalesce(p.email, '') ILIKE $4 ESCAPE '\\'
                     OR ($5::text IS NOT NULL AND (regexp_replace(coalesce(m.phone, o.phone, ''), '\\D', '', 'g') LIKE $5 OR regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g') LIKE $5)))),
           page AS (SELECT key, min(coalesce(p_name, full_name)) AS sort FROM hit GROUP BY key ORDER BY 2, 1 LIMIT $6 OFFSET $7)
           SELECT h.key, h.family, h.id, h.full_name AS "fullName", to_char(h.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", h.years, h.level, h.status, h.is_walk_in AS "isWalkIn",
                  coalesce(h.account_id = h.family, false) AS "isParent",
                  coalesce(h.phone, h.o_phone) AS phone, coalesce(h.email, h.o_email) AS email, coalesce(h.o_login, false) AS login,
                  h.p_name AS "parentName", h.p_phone AS "parentPhone", h.p_email AS "parentEmail", h.p_login AS "parentLogin",
                  (SELECT count(*)::int FROM guardian_riders g JOIN riders w ON w.id = g.rider_id WHERE g.guardian_account_id = h.family AND w.branch_id = $1 AND w.anonymised_at IS NULL) AS wards,
                  (SELECT count(*)::int FROM hit) AS "totalRiders", (SELECT count(DISTINCT key)::int FROM hit) AS "totalFamilies"
             FROM hit h JOIN page g ON g.key = h.key
            ORDER BY g.sort, h.key, coalesce(h.account_id = h.family, false) DESC, h.date_of_birth, h.full_name`,
          [branchId, q.status ?? null, q.view, q.q ? likePattern(q.q) : null, /^\d{3,}$/.test(digits) ? `%${digits}%` : null, q.limit, q.offset],
        )
      ).rows;
      const families = new Map<string, { key: string; parent: { name: string; phone: string | null; email: string | null; loginAllowed: boolean; wards: number } | null; riders: Record<string, unknown>[] }>();
      for (const r of rows) {
        const { key, family, parentName, parentPhone, parentEmail, parentLogin, wards, totalRiders: _r, totalFamilies: _f, ...rider } = r;
        if (!families.has(key)) families.set(key, { key, parent: family ? { name: parentName, phone: parentPhone, email: parentEmail, loginAllowed: parentLogin, wards } : null, riders: [] });
        families.get(key)!.riders.push(rider);
      }
      return { total: (rows[0]?.totalRiders ?? 0) as number, totalFamilies: (rows[0]?.totalFamilies ?? 0) as number, families: [...families.values()] };
    });
  }

  async get(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const rider = await this.load(c, id, user);
      // Planning and finance work does not need anyone's medical details.
      if (user.title && NO_MEDICAL.includes(user.title)) return { ...rider, medicalNotes: null, allergies: null };
      // Staff who are shown medical details leave a trace: who looked, at whom and when, never the text itself (BR-027).
      if (!isCustomer(user) && (rider.medicalNotes || rider.allergies)) await writeAudit(c, user, rider.branchId, AUDIT.RIDER_MEDICAL_VIEW, ENTITY.RIDER, id, {});
      return rider;
    });
  }

  /** Every class and ride this rider has been booked into, newest first, with how it ended. */
  async history(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      await this.load(c, id, user, 'r.id');
      const bookings = (
        await c.query(
          `SELECT b.id, b.number, b.weekly, b.status, b.attendance, b.lesson_outcome AS "outcome",
                  -- The instructor's own notes are for the club. The family sees the outcome and the skills.
                  CASE WHEN $2::boolean THEN NULL ELSE b.instructor_notes END AS "notes",
                  (SELECT h.name FROM horses h WHERE h.id = b.actual_horse_id) AS "actualHorse",
                  (SELECT string_agg(k.name, ', ' ORDER BY k.name) FROM skills k WHERE k.id = ANY(b.skills_practised)) AS skills,
                  b.pay_with AS "payWith", b.source, b.cancel_cause AS "cancelCause", b.consumed_class AS "consumedClass", o.title, o.format, lower(o.during) AS "startsAt",
                  coalesce((SELECT rp.number FROM rider_packages rp WHERE rp.id = b.rider_package_id), b.ride_number) AS "packageNumber",
                  (SELECT a.name FROM arenas a WHERE a.id = o.arena_id) AS arena,
                  coalesce((SELECT t.name FROM ride_types t WHERE t.id = o.ride_type_id), o.title) AS "rideType",
                  (SELECT string_agg(h.name, ', ' ORDER BY h.name) FROM horse_assignments a JOIN horses h ON h.id = a.horse_id WHERE a.occurrence_id = o.id AND a.rider_id = b.rider_id) AS horse
             FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE b.rider_id = $1 ORDER BY lower(o.during) DESC LIMIT 200`,
          [id, isCustomer(user)],
        )
      ).rows;
      return { bookings };
    });
  }

  async update(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const b: Record<string, unknown> = parse(isCustomer(user) ? UpdateRiderCustomer : UpdateRiderStaff, body);
    // Whitelist: only these keys ever become column names.
    const COLUMNS: Record<string, string> = { fullName: 'full_name', dateOfBirth: 'date_of_birth', medicalNotes: 'medical_notes', allergies: 'allergies', emergencyContact: 'emergency_contact', ...ABOUT };
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId", r.status, r.email, r.account_id AS "accountId"', true);
      if (r.status === RIDER_STATUS.ARCHIVED) throw new ConflictException('This rider has been archived.');
      if (typeof b.email === 'string' && b.email.toLowerCase() !== (r.email ?? '').toLowerCase()) {
        const guardians = (await c.query(`SELECT guardian_account_id AS id FROM guardian_riders WHERE rider_id = $1`, [id])).rows.map((g) => g.id as string);
        await assertEmailFree(c, b.email, { riderId: id, accountIds: [r.accountId, ...guardians] }, { named: !isCustomer(user) });
      }
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [key, col] of Object.entries(COLUMNS)) {
        if (!(key in b)) continue;
        params.push(key === 'emergencyContact' ? (b[key] === null ? null : JSON.stringify(b[key])) : b[key]);
        sets.push(`${col} = $${params.length}${key === 'emergencyContact' ? '::jsonb' : ''}`);
      }
      await c.query(`UPDATE riders SET ${sets.join(', ')} WHERE id = $1`, params);
      // Staff adding an adult's email later gives them online access too.
      if (!isCustomer(user) && typeof b.email === 'string') {
        const x = (await c.query(`SELECT full_name AS name, phone, account_id AS "accountId", (date_of_birth <= current_date - interval '18 years') AS adult,
                                        EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = riders.id) AS guarded FROM riders WHERE id = $1`, [id])).rows[0];
        if (x.adult && !x.accountId && !x.guarded) {
          const own = await onlineAccount(c, r.branchId, { email: b.email, name: x.name, phone: x.phone }, user);
          await c.query(`UPDATE riders SET account_id = $2 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM riders y WHERE y.account_id = $2)`, [id, own]);
        }
      }
      await writeAudit(c, user, r.branchId, AUDIT.RIDER_UPDATE, ENTITY.RIDER, id, { fields: Object.keys(b) }); // field names only, never the medical text
      return this.load(c, id, user);
    });
  }

  /** What changing the level would cancel, asked before saving so the manager can decide. Changes nothing. */
  async previewLevel(rawId: string, query: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { level } = parse(LevelPreview, query);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.level');
      if (r.level === level) return { rides: [], limitedPackage: null };
      // A package limited to other levels will not pay for rides of the new one.
      const limited = (await c.query(
        `SELECT pt.name, pt.levels::text[] AS levels FROM rider_packages rp JOIN package_types pt ON pt.id = rp.package_type_id
          WHERE rp.rider_id = $1 AND rp.status IN ('active','frozen') AND (rp.valid_until IS NULL OR rp.valid_until > now())
            AND cardinality(pt.levels) > 0 AND NOT ($2 = ANY (pt.levels::text[])) LIMIT 1`,
        [id, level],
      )).rows[0] as { name: string; levels: string[] } | undefined;
      return { rides: await ridesAhead(c, id), limitedPackage: limited ?? null };
    });
  }

  /**
   * Changes a rider's level. Rides still ahead were booked for the old level, so they are cancelled with it, once the manager has
   * said so: the level and every cancellation are saved together.
   */
  async setLevel(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { level, reason, cancelRides } = parse(SetLevel, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId", r.level', true);
      if (r.level === level) return { id, level, ridesCancelled: 0 };
      const ahead = await ridesAhead(c, id);
      if (ahead.length && !cancelRides) throw new ConflictException(problem(`This rider has ${ahead.length} ride(s) booked ahead. Changing the level cancels them.`, RIDER_PROBLEM.RIDES_AHEAD));
      await c.query(`UPDATE riders SET level = $2 WHERE id = $1`, [id, level]);
      await cancelForLevelChange(c, { id, branchId: r.branchId, level }, ahead, user);
      await c.query(`INSERT INTO rider_level_history (branch_id, rider_id, from_level, to_level, reason, changed_by, note) VALUES ($1,$2,$3,$4,'correction',$5,$6)`, [r.branchId, id, r.level, level, user.id, reason]);
      await writeAudit(c, user, r.branchId, AUDIT.RIDER_LEVEL, ENTITY.RIDER, id, { from: r.level, to: level, reason, ridesCancelled: ahead.length });
      return { id, level, ridesCancelled: ahead.length };
    });
  }

  async setStatus(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { status, reason, from, until } = parse(SetStatus, body);
    if (from && until && until < from) throw new BadRequestException({ message: 'The request is not valid.', problems: [{ field: 'until', message: 'must not be before the first day' }] });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId", r.status', true);
      if (r.status === status) throw new ConflictException(problem(`The rider is already ${status}.`, RIDER_PROBLEM.SAME_STATUS));
      if (r.status === RIDER_STATUS.ARCHIVED) throw new ConflictException(problem('An archived rider cannot be changed.', RIDER_PROBLEM.NOT_ALLOWED_STATUS));
      // Reception handles sign-ups only. Restricting or suspending someone is a manager's decision.
      if (user.role === ROLE.RECEPTION) {
        const decidingSignup = r.status === RIDER_STATUS.PENDING_REVIEW && (status === RIDER_STATUS.ACTIVE || status === RIDER_STATUS.INACTIVE);
        if (!decidingSignup) throw new ForbiddenException('Only a manager can change a rider\'s status after sign-up.');
      }
      // Everything except an approval needs a written reason, so the history says why.
      if (status !== RIDER_STATUS.ACTIVE && !reason) {
        throw new BadRequestException({ message: 'A reason is required.', problems: [{ field: 'reason', message: 'is required unless approving' }] });
      }
      const limited = status === RIDER_STATUS.RESTRICTED || status === RIDER_STATUS.SUSPENDED;
      await c.query(`UPDATE riders SET status = $2, restricted_from = $3, restricted_until = $4 WHERE id = $1`, [id, status, limited ? (from ?? null) : null, limited ? (until ?? null) : null]);
      await writeAudit(c, user, r.branchId, AUDIT.RIDER_STATUS, ENTITY.RIDER, id, { from: r.status, to: status, reason: reason ?? null, ...(from ? { effectiveFrom: from } : {}), ...(until ? { effectiveUntil: until } : {}) });
      return { id, status };
    });
  }

  async guardians(rawId: string, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      await this.load(c, id, user, 'r.id');
      const rows = (
        await c.query(`SELECT a.id AS "accountId", a.full_name AS "fullName", a.email, a.phone, a.login_allowed AS "loginAllowed", g.relationship, g.has_authority AS "hasAuthority", g.is_primary AS "isPrimary", g.is_billing AS "isBilling", g.is_emergency AS "isEmergency"
                         FROM guardian_riders g JOIN accounts a ON a.id = g.guardian_account_id WHERE g.rider_id = $1 ORDER BY g.is_primary DESC, a.full_name`, [id])
      ).rows;
      return { guardians: rows };
    });
  }

  async addGuardian(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { accountId, ...flags } = parse(AddGuardian, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId"', true);
      const ok = await c.query(
        `SELECT 1 FROM accounts a JOIN account_branches ab ON ab.account_id = a.id WHERE a.id = $1 AND ab.branch_id = $2 AND a.role = $3 AND a.status = $4`,
        [accountId, r.branchId, ROLE.CUSTOMER, ACCOUNT_STATUS.ACTIVE],
      );
      if (!ok.rowCount) throw new UnprocessableEntityException(problem('That person is not a customer of this branch.', RIDER_PROBLEM.GUARDIAN_NOT_ELIGIBLE));
      const ins = await c.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [accountId, id]);
      if (!ins.rowCount) throw new ConflictException('That person is already a guardian of this rider.');
      if (Object.keys(flags).length) await this.setFlags(c, id, accountId, flags);
      await writeAudit(c, user, r.branchId, AUDIT.GUARDIAN_ADD, ENTITY.RIDER, id, { accountId, ...flags });
      return { riderId: id, accountId };
    });
  }

  /** One primary and one billing contact at most: naming a new one takes the mark off the old one. */
  private async setFlags(c: Tx, riderId: string, accountId: string, flags: Record<string, unknown>) {
    const columns: Record<string, string> = { relationship: 'relationship', hasAuthority: 'has_authority', isPrimary: 'is_primary', isBilling: 'is_billing', isEmergency: 'is_emergency' };
    if (flags.isPrimary === true) await c.query(`UPDATE guardian_riders SET is_primary = false WHERE rider_id = $1`, [riderId]);
    if (flags.isBilling === true) await c.query(`UPDATE guardian_riders SET is_billing = false WHERE rider_id = $1`, [riderId]);
    const keys = Object.keys(flags).filter((k) => k in columns && flags[k] !== undefined);
    if (!keys.length) return 0;
    return (await c.query(`UPDATE guardian_riders SET ${keys.map((k, i) => `${columns[k]} = $${i + 3}`).join(', ')} WHERE rider_id = $1 AND guardian_account_id = $2`, [riderId, accountId, ...keys.map((k) => flags[k])])).rowCount;
  }

  async updateGuardian(rawId: string, rawAccountId: string, body: unknown, user: AuthUser) {
    const { id, accountId } = parse(GuardianParams, { id: rawId, accountId: rawAccountId });
    const flags = parse(UpdateGuardian, body);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, 'r.id, r.branch_id AS "branchId"', true);
      if (!(await this.setFlags(c, id, accountId, flags))) throw new NotFoundException('That person is not a guardian of this rider.');
      await writeAudit(c, user, r.branchId, 'guardian.update', ENTITY.RIDER, id, { accountId, ...flags });
      return { riderId: id, accountId };
    });
  }

  async removeGuardian(rawId: string, rawAccountId: string, user: AuthUser) {
    const { id, accountId } = parse(GuardianParams, { id: rawId, accountId: rawAccountId });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const r = await this.load(c, id, user, `r.id, r.branch_id AS "branchId", to_char(r.date_of_birth, 'YYYY-MM-DD') AS dob`, true);
      const links = (await c.query(`SELECT guardian_account_id AS "accountId" FROM guardian_riders WHERE rider_id = $1 FOR UPDATE`, [id])).rows;
      if (!links.some((l) => l.accountId === accountId)) throw new NotFoundException('That person is not a guardian of this rider.');
      // A child must always have someone responsible for them.
      if (links.length === 1 && ageOn(r.dob) < 18) throw new ConflictException(problem('A rider under 18 must keep at least one guardian.', RIDER_PROBLEM.LAST_GUARDIAN));
      await c.query(`DELETE FROM guardian_riders WHERE rider_id = $1 AND guardian_account_id = $2`, [id, accountId]);
      await writeAudit(c, user, r.branchId, AUDIT.GUARDIAN_REMOVE, ENTITY.RIDER, id, { accountId });
      return { riderId: id, accountId, removed: true };
    });
  }
}
