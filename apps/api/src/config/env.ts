// The one place that reads process.env. Everything else gets a typed, validated AppConfig.
//
// Rules:
//  - Secrets and connection URLs have NO default. If they are missing the API refuses to start, and says which ones.
//  - Tunable values (ports, lifetimes, limits) have a documented default, so only changes need to be written down.
//  - A blank line in .env counts as "not set", so it uses the default instead of silently becoming 0 or NaN.
//  - A value that is not a number, or is out of range, stops the start. It never quietly turns a protection off.
import { z } from 'zod';
import { ROLES, TEST_DATABASE_SUFFIX } from './constants.ts';
import type { S3Settings } from '../riders/s3-storage.ts';

export const APP_CONFIG = 'APP_CONFIG';

export class ConfigError extends Error {}

const blankIsUnset = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const int = (min: number, max: number, fallback: number) =>
  z.preprocess(blankIsUnset, z.coerce.number().int().min(min).max(max).default(fallback));
const flag = (fallback: boolean) =>
  z.preprocess(blankIsUnset, z.enum(['true', 'false']).default(fallback ? 'true' : 'false').transform((v) => v === 'true'));
const text = (fallback: string) => z.preprocess(blankIsUnset, z.string().min(1).default(fallback));
const optionalText = (min: number) => z.preprocess(blankIsUnset, z.string().min(min, `must be at least ${min} characters`).optional());
const postgresUrl = z
  .string({ error: (i) => (i.input === undefined ? 'is required' : undefined) })
  .refine((s) => /^postgres(ql)?:\/\/.+/.test(s), 'must be a postgres:// connection URL');

const RuntimeEnv = z.object({
  NODE_ENV: z.preprocess(blankIsUnset, z.enum(['development', 'test', 'production']).default('development')),
  PORT: int(1, 65535, 3000),

  DATABASE_URL: postgresUrl,
  DB_POOL_MAX: int(1, 200, 10),
  DB_IDLE_TIMEOUT_MS: int(1_000, 3_600_000, 30_000),
  DB_STATEMENT_TIMEOUT_MS: int(100, 600_000, 15_000), // a query that runs longer than this is cancelled
  DB_SSL: flag(false),

  // What the API writes to its log. error < warn < log < debug < verbose: "log" (the default) shows one line per request plus warnings and errors.
  // The format is "json" (one JSON object per line, for a log service such as Vercel's) in production and "text" (readable) elsewhere.
  LOG_LEVEL: z.preprocess(blankIsUnset, z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log')),
  LOG_FORMAT: z.preprocess(blankIsUnset, z.enum(['text', 'json']).optional()),

  COOKIE_SECURE: flag(false), // set to true wherever the site runs on https (always in production): the cookie then never travels over plain http

  JWT_SECRET: z
    .string({ error: (i) => (i.input === undefined ? 'is required' : undefined) })
    .min(32, 'must be at least 32 characters. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"'),
  JWT_ISSUER: text('trot'),
  JWT_AUDIENCE: text('trot-api'),
  ACCESS_TOKEN_TTL_SECONDS: int(60, 86_400, 15 * 60),
  REFRESH_TOKEN_TTL_DAYS: int(1, 365, 14),
  IDLE_TIMEOUT_MINUTES: int(0, 10_080, 30), // a sign-in with no activity this long ends; 0 turns it off

  MAX_FAILED_LOGINS: int(1, 100, 5),
  LOCKOUT_MINUTES: int(1, 1_440, 15),
  AUTH_RATE_LIMIT: int(1, 100_000, 20), // sign-in requests allowed per address per window
  GENERAL_RATE_LIMIT: int(1, 10_000_000, 600), // requests allowed per address per window, across all routes
  RATE_LIMIT_WINDOW_SECONDS: int(1, 3_600, 60),
  RATE_LIMIT_KEY_PREFIX: z.preprocess(blankIsUnset, z.string().max(64).default('')), // keeps counters apart when environments share one database

  // Websites allowed to call the API from a browser, comma separated. Empty = no browser site is allowed.
  CORS_ORIGINS: z.preprocess(blankIsUnset, z.string().default('')),
  TRUST_PROXY: int(0, 10, 0), // number of reverse proxies in front of the API; 0 = none
  HSTS_MAX_AGE_SECONDS: int(0, 63_072_000, 15_552_000),

  // How often the background job runs: it releases unpaid holds, passes on unanswered waitlist offers and expires old packages. 0 = off.
  JOBS_INTERVAL_SECONDS: int(0, 86_400, 60),
  // Where there is no long-running server, an outside scheduler calls GET /internal/jobs with "Authorization: Bearer <this>".
  // Blank = that address does not exist.
  CRON_SECRET: optionalText(16),
  // Set when browsers reach the API under a path on the website's own address, such as /api. The sign-in cookie needs to know.
  PUBLIC_API_PATH: z.preprocess(blankIsUnset, z.string().regex(/^(\/[A-Za-z0-9_-]+)+$/, 'must look like /api').default('')),

  // Where uploaded rider documents are kept, and the largest file accepted. Use a folder that is backed up and survives a restart.
  UPLOAD_DIR: text('./data/uploads'),
  UPLOAD_MAX_BYTES: int(1_024, 26_214_400, 5_242_880),
  // "local" keeps the files in UPLOAD_DIR. "s3" keeps them in a private Amazon S3 bucket (or a service that works like it).
  STORAGE_DRIVER: z.preprocess(blankIsUnset, z.enum(['local', 's3']).default('local')),
  S3_BUCKET: optionalText(3),
  S3_REGION: optionalText(2),
  S3_ENDPOINT: z.preprocess(blankIsUnset, z.string().refine((s) => /^https?:\/\/[^/\s]+/.test(s), 'must be an address such as http://127.0.0.1:8333').optional()),
  S3_FORCE_PATH_STYLE: flag(false), // true for most services that are not Amazon
  S3_PREFIX: z.preprocess(blankIsUnset, z.string().max(100).regex(/^([A-Za-z0-9._-]+\/)*$/, 'must end with a slash, such as staging/').default('')),
  S3_ACCESS_KEY_ID: optionalText(3),
  S3_SECRET_ACCESS_KEY: optionalText(8),

  // Two-step sign-in. Anyone may switch it on for their own account. These roles MUST: until they have set it up they can sign in but do
  // nothing except set it up. Comma separated, for example: owner,manager. Blank = nobody is forced.
  MFA_REQUIRED_ROLES: z.preprocess(blankIsUnset, z.string().default('')),
  // Encrypts the authenticator secrets in the database. Blank = derived from JWT_SECRET (then changing JWT_SECRET makes everyone set it up again).
  MFA_ENCRYPTION_KEY: optionalText(32),
  MFA_ISSUER: text('Saddlio'), // the name an authenticator app shows
  // "Sign in with Google" for customers. Blank = the button is not offered. The ID comes from the Google Cloud console.
  GOOGLE_CLIENT_ID: optionalText(10),
  // The web app's address, written into the welcome email. Blank = the first of CORS_ORIGINS, or no link.
  WEB_URL: optionalText(8),
  /** 'true' lets customers create accounts (also with Google), add riders and book by themselves. Off unless set. */
  CUSTOMER_SELF_SERVICE: z.preprocess((v) => v === 'true', z.boolean()),
  // Only for tests: where Google's signing keys are read from. Ignored in production.
  GOOGLE_KEYS_URL: optionalText(8),

  // Messages. "log" writes a line to the log instead of sending (development); "off" sends nothing and records the message as skipped.
  NOTIFY_EMAIL: z.preprocess(blankIsUnset, z.enum(['log', 'smtp', 'off']).default('log')),
  NOTIFY_SMS: z.preprocess(blankIsUnset, z.enum(['log', 'off']).default('off')),
  // Send a message as soon as the request that queued it is done, rather than only on the background job's next run.
  NOTIFY_IMMEDIATELY: flag(true),
  SMTP_HOST: optionalText(1),
  SMTP_PORT: int(1, 65535, 587),
  SMTP_SECURE: flag(false), // true for a connection that starts encrypted (usually port 465)
  SMTP_USER: optionalText(1),
  SMTP_PASS: optionalText(1),
  EMAIL_FROM: optionalText(3), // for example: Saddlio Club <no-reply@club.example>
  REMINDER_HOURS: int(1, 168, 24), // a class reminder goes out when the class is this many hours away
  LOW_BALANCE_CLASSES: int(1, 20, 2), // warn when a package has this many classes or fewer left
  PACKAGE_EXPIRY_NOTICE_DAYS: int(1, 60, 7),
  DOCUMENT_EXPIRY_NOTICE_DAYS: int(1, 90, 14),
}).superRefine((e, ctx) => {
  if (e.NODE_ENV === 'production' && !e.COOKIE_SECURE) ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'must be true in production, so the sign-in cookie never travels over plain http' });
  const roles = e.MFA_REQUIRED_ROLES.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = roles.filter((r) => !(ROLES as readonly string[]).includes(r));
  if (unknown.length) ctx.addIssue({ code: 'custom', path: ['MFA_REQUIRED_ROLES'], message: `has unknown roles: ${unknown.join(', ')}. Use any of: ${ROLES.join(', ')}` });
  if (e.STORAGE_DRIVER === 's3') {
    const missing = (name: 'S3_BUCKET' | 'S3_REGION' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY', why: string) => { if (!e[name]) ctx.addIssue({ code: 'custom', path: [name], message: why }); };
    missing('S3_BUCKET', 'is required when STORAGE_DRIVER=s3');
    missing('S3_REGION', 'is required when STORAGE_DRIVER=s3');
    if (e.S3_ACCESS_KEY_ID) missing('S3_SECRET_ACCESS_KEY', 'is required with S3_ACCESS_KEY_ID');
    if (e.S3_SECRET_ACCESS_KEY) missing('S3_ACCESS_KEY_ID', 'is required with S3_SECRET_ACCESS_KEY');
    // Medical documents must not cross a network unencrypted.
    if (e.NODE_ENV === 'production' && e.S3_ENDPOINT?.startsWith('http://')) ctx.addIssue({ code: 'custom', path: ['S3_ENDPOINT'], message: 'must use https in production' });
  }
  if (e.NOTIFY_EMAIL === 'smtp') {
    if (!e.SMTP_HOST) ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'is required when NOTIFY_EMAIL=smtp' });
    if (!e.EMAIL_FROM) ctx.addIssue({ code: 'custom', path: ['EMAIL_FROM'], message: 'is required when NOTIFY_EMAIL=smtp' });
  }
});

export interface AppConfig {
  port: number;
  db: { url: string; poolMax: number; idleTimeoutMs: number; statementTimeoutMs: number; ssl: boolean };
  auth: {
    jwtSecret: string;
    issuer: string;
    audience: string;
    accessTtlSeconds: number;
    refreshTtlDays: number;
    /** Minutes of no activity after which a sign-in ends (0 = never). */
    idleMinutes: number;
    cookieSecure: boolean;
    /** The path browsers put in front of the API's addresses, or '' when the API has an address of its own. */
    publicApiPath: string;
    mfaRequiredRoles: string[];
    mfaEncryptionKey: string;
    mfaIssuer: string;
    google: { clientId: string | null; keysUrl: string };
    customerSelfService: boolean;
    maxFailedLogins: number;
    lockoutMinutes: number;
  };
  logging: { level: 'error' | 'warn' | 'log' | 'debug' | 'verbose'; json: boolean };
  rateLimit: { authMax: number; generalMax: number; windowMs: number; keyPrefix: string };
  http: { webUrl: string | null; corsOrigins: string[]; trustProxy: number; hstsMaxAgeSeconds: number };
  jobs: { intervalSeconds: number; cronSecret: string | null };
  /** s3 is null while files are kept in the local folder. */
  uploads: { dir: string; maxBytes: number; s3: S3Settings | null };
  notifications: {
    email: 'log' | 'smtp' | 'off';
    sms: 'log' | 'off';
    immediate: boolean;
    smtp: { host: string; port: number; secure: boolean; user?: string; pass?: string } | null;
    from: string | null;
    reminderHours: number;
    lowBalanceClasses: number;
    packageExpiryNoticeDays: number;
    documentExpiryNoticeDays: number;
  };
}

function fail(what: string, error: z.ZodError): never {
  const lines = error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  throw new ConfigError(`Invalid ${what}:\n${lines.join('\n')}\nSet these in the .env file at the project root (see .env.example).`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const r = RuntimeEnv.safeParse(env);
  if (!r.success) fail('configuration', r.error);
  const e = r.data;
  return {
    port: e.PORT,
    db: { url: e.DATABASE_URL, poolMax: e.DB_POOL_MAX, idleTimeoutMs: e.DB_IDLE_TIMEOUT_MS, statementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS, ssl: e.DB_SSL },
    auth: {
      jwtSecret: e.JWT_SECRET,
      issuer: e.JWT_ISSUER,
      audience: e.JWT_AUDIENCE,
      accessTtlSeconds: e.ACCESS_TOKEN_TTL_SECONDS,
      refreshTtlDays: e.REFRESH_TOKEN_TTL_DAYS,
      idleMinutes: e.IDLE_TIMEOUT_MINUTES,
      cookieSecure: e.COOKIE_SECURE,
      publicApiPath: e.PUBLIC_API_PATH,
      mfaRequiredRoles: e.MFA_REQUIRED_ROLES.split(',').map((s) => s.trim()).filter(Boolean),
      mfaEncryptionKey: e.MFA_ENCRYPTION_KEY ?? e.JWT_SECRET,
      mfaIssuer: e.MFA_ISSUER,
      customerSelfService: e.CUSTOMER_SELF_SERVICE,
      google: { clientId: e.GOOGLE_CLIENT_ID ?? null, keysUrl: (e.NODE_ENV !== 'production' && e.GOOGLE_KEYS_URL) || 'https://www.googleapis.com/oauth2/v3/certs' },
      maxFailedLogins: e.MAX_FAILED_LOGINS,
      lockoutMinutes: e.LOCKOUT_MINUTES,
    },
    logging: { level: e.LOG_LEVEL, json: (e.LOG_FORMAT ?? (e.NODE_ENV === 'production' ? 'json' : 'text')) === 'json' },
    rateLimit: { authMax: e.AUTH_RATE_LIMIT, generalMax: e.GENERAL_RATE_LIMIT, windowMs: e.RATE_LIMIT_WINDOW_SECONDS * 1_000, keyPrefix: e.RATE_LIMIT_KEY_PREFIX },
    http: {
      corsOrigins: e.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
      webUrl: e.WEB_URL ?? (e.CORS_ORIGINS.split(',')[0]?.trim() || null),
      trustProxy: e.TRUST_PROXY,
      hstsMaxAgeSeconds: e.HSTS_MAX_AGE_SECONDS,
    },
    jobs: { intervalSeconds: e.JOBS_INTERVAL_SECONDS, cronSecret: e.CRON_SECRET ?? null },
    uploads: {
      dir: e.UPLOAD_DIR, maxBytes: e.UPLOAD_MAX_BYTES,
      s3: e.STORAGE_DRIVER === 's3'
        ? { bucket: e.S3_BUCKET!, region: e.S3_REGION!, endpoint: e.S3_ENDPOINT, forcePathStyle: e.S3_FORCE_PATH_STYLE, prefix: e.S3_PREFIX, accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY }
        : null,
    },
    notifications: {
      email: e.NOTIFY_EMAIL, sms: e.NOTIFY_SMS, immediate: e.NOTIFY_IMMEDIATELY,
      smtp: e.SMTP_HOST ? { host: e.SMTP_HOST, port: e.SMTP_PORT, secure: e.SMTP_SECURE, user: e.SMTP_USER, pass: e.SMTP_PASS } : null,
      from: e.EMAIL_FROM ?? null,
      reminderHours: e.REMINDER_HOURS, lowBalanceClasses: e.LOW_BALANCE_CLASSES,
      packageExpiryNoticeDays: e.PACKAGE_EXPIRY_NOTICE_DAYS, documentExpiryNoticeDays: e.DOCUMENT_EXPIRY_NOTICE_DAYS,
    },
  };
}

// ---------- settings for the migration and seed scripts (they connect as the superuser) ----------

const AdminEnv = z.object({
  NODE_ENV: z.preprocess(blankIsUnset, z.enum(['development', 'test', 'production']).default('development')),
  ADMIN_DATABASE_URL: postgresUrl,
  TEST_ADMIN_DATABASE_URL: z.preprocess(blankIsUnset, postgresUrl.optional()),
  APP_DB_PASSWORD: optionalText(8), // password for the limited trot_app role. Set it in development; in production set it by hand.
  SEED_PASSWORD: optionalText(10), // password given to the demo accounts by db:seed
});

export interface AdminConfig {
  /** True when NODE_ENV=production. The seed refuses to run then. */
  isProduction: boolean;
  /** The database the script works on. */
  databaseUrl: string;
  /** A connection to the server's main database, used to drop and create the test database. */
  serverUrl: string;
  appDbPassword?: string;
  seedPassword?: string;
}

export const databaseName = (url: string) => decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));

export function loadAdminConfig(target: 'dev' | 'test', env: NodeJS.ProcessEnv = process.env): AdminConfig {
  const r = AdminEnv.safeParse(env);
  if (!r.success) fail('script configuration', r.error);
  const e = r.data;
  let databaseUrl = e.ADMIN_DATABASE_URL;
  if (target === 'test') {
    if (!e.TEST_ADMIN_DATABASE_URL) throw new ConfigError('Invalid script configuration:\n  - TEST_ADMIN_DATABASE_URL: is required to set up the test database\nSet it in the .env file at the project root (see .env.example).');
    const testName = databaseName(e.TEST_ADMIN_DATABASE_URL);
    if (testName === databaseName(e.ADMIN_DATABASE_URL)) {
      throw new ConfigError('TEST_ADMIN_DATABASE_URL must point at a different database than ADMIN_DATABASE_URL. The tests must never run on your development data.');
    }
    if (!testName.endsWith(TEST_DATABASE_SUFFIX)) {
      throw new ConfigError(`TEST_ADMIN_DATABASE_URL must name a database that ends in "${TEST_DATABASE_SUFFIX}", because it is dropped and rebuilt on every test run. Got "${testName}".`);
    }
    databaseUrl = e.TEST_ADMIN_DATABASE_URL;
  }
  return {
    isProduction: e.NODE_ENV === 'production',
    databaseUrl,
    serverUrl: e.ADMIN_DATABASE_URL,
    appDbPassword: e.APP_DB_PASSWORD,
    seedPassword: e.SEED_PASSWORD,
  };
}
