import { BadRequestException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type pg from 'pg';
import { ACCOUNT_STATUS, AUDIT, ENTITY, LIMITS, ROLE } from '../config/constants.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { DbService } from '../db/db.service.ts';
import { AuthService } from './auth.service.ts';
import type { SessionAccount } from './auth.service.ts';
import { ResetService } from './reset.service.ts';
import { TokenService } from './tokens.ts';

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const refused = () => new UnauthorizedException('Google sign-in did not work for this account.');

/** How a parent or rider gets an account of their own: with a code sent to their email or phone, or with Google. */
@Injectable()
export class SignupService {
  private readonly googleKeys: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ResetService) private readonly resets: ResetService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.googleKeys = createRemoteJWKSet(new URL(config.auth.google.keysUrl));
  }

  /** What the sign-in screen may offer. Public. */
  async options() {
    const branches = (await this.db.query(`SELECT id, name FROM branches ORDER BY name`)).rows as { id: string; name: string }[];
    const selfSignup = this.config.auth.customerSelfService;
    return { googleClientId: selfSignup ? this.config.auth.google.clientId : null, selfSignup, branches };
  }

  private async createCustomer(c: pg.PoolClient, p: { fullName: string; email: string | null; phone: string | null; branchId?: string; via: string }): Promise<void> {
    const all = (await c.query(`SELECT id FROM branches`)).rows as { id: string }[];
    const branchId = p.branchId ?? (all.length === 1 ? all[0]!.id : undefined);
    if (!branchId) throw new BadRequestException({ message: 'Choose a branch.', problems: [{ field: 'branchId', message: 'is required' }] });
    if (!all.some((b) => b.id === branchId)) throw new NotFoundException('Branch not found.');
    const id: string = (await c.query(`INSERT INTO accounts (role, full_name, email, phone) VALUES ($1,$2,$3,$4) RETURNING id`, [ROLE.CUSTOMER, p.fullName, p.email, p.phone])).rows[0].id;
    await c.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, branchId]);
    // The id is sent twice: Postgres cannot give one placeholder two types.
    await c.query(`INSERT INTO audit_log (actor_account_id, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)`, [id, AUDIT.ACCOUNT_CREATE, ENTITY.ACCOUNT, id, JSON.stringify({ role: ROLE.CUSTOMER, via: p.via })]);
  }

  /**
   * Starts a sign-up. A parent already added at the desk keeps that account (and its riders); anyone else gets a new one.
   * Either way a code is sent, and choosing a password with it (POST /auth/reset) proves the address is theirs.
   * The answer is always the same, so nobody can find out which addresses have accounts.
   */
  async register(b: { fullName: string; email?: string; phone?: string; branchId?: string }) {
    if (!this.config.auth.customerSelfService) throw new NotFoundException('Ask the club to add you: there is no signing up online.');
    const identifier = (b.email ?? b.phone) as string;
    await this.db.tx(async (c) => {
      // Two requests for the same address are handled one after the other.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`signup:${identifier}`]);
      const known = await c.query(`SELECT 1 FROM accounts WHERE lower(email) = lower($1) OR phone = $1`, [identifier]);
      if (!known.rowCount) await this.createCustomer(c, { fullName: b.fullName, email: b.email ?? null, phone: b.phone ?? null, branchId: b.branchId, via: 'sign-up' });
    });
    return this.resets.forgot(identifier);
  }

  /** Signs a customer in with the ID token Google gave the browser. Staff always use their password. */
  async google(b: { credential: string; branchId?: string }, userAgent?: string) {
    const { clientId } = this.config.auth.google;
    if (!clientId || !this.config.auth.customerSelfService) throw new NotFoundException('Google sign-in is not set up.');
    let claims: Record<string, unknown>;
    try {
      claims = (await jwtVerify(b.credential, this.googleKeys, { issuer: GOOGLE_ISSUERS, audience: clientId, algorithms: ['RS256'], requiredClaims: ['exp'] })).payload;
    } catch {
      throw refused();
    }
    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
    if (!email || claims.email_verified !== true) throw refused();
    const fullName = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim().slice(0, LIMITS.nameMax) : email;

    const account = await this.db.tx(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`signup:${email}`]);
      const find = () => c.query(`SELECT id, role, full_name, status, login_allowed, locale, theme FROM accounts WHERE lower(email) = $1`, [email]);
      let row = (await find()).rows[0];
      if (!row) {
        await this.createCustomer(c, { fullName, email, phone: null, branchId: b.branchId, via: 'google' });
        row = (await find()).rows[0];
      }
      return row as SessionAccount & { status: string; login_allowed: boolean };
    });
    if (account.role !== ROLE.CUSTOMER || account.status !== ACCOUNT_STATUS.ACTIVE || !account.login_allowed) throw refused();
    const mfa = await this.db.query(`SELECT 1 FROM account_mfa WHERE account_id = $1 AND confirmed_at IS NOT NULL`, [account.id]);
    if (mfa.rowCount) return { mfaRequired: true as const, mfaToken: await this.tokens.signMfa(account.id), expiresIn: LIMITS.mfaTokenSeconds };
    return this.auth.startSession(account, userAgent);
  }
}
