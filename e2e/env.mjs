// Settings for the browser tests. They use their own database, ports and passwords, so a developer's data and running
// app are left alone, and nothing is ever emailed. Only the database server and APP_DB_PASSWORD come from .env (or CI).
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const envFile = `${ROOT}/.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const API_PORT = 3100;
export const WEB_PORT = 5174;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
const DATABASE = 'trot_e2e_test';

// This file is read again by every Playwright process; the values made on the first read are handed down to the others.
if (!process.env.E2E_READY) {
  const { TEST_ADMIN_DATABASE_URL: base, APP_DB_PASSWORD: appPassword } = process.env;
  if (!base || !appPassword) throw new Error('Browser tests need TEST_ADMIN_DATABASE_URL and APP_DB_PASSWORD (see .env.example).');
  const admin = new URL(base);
  admin.pathname = `/${DATABASE}`;
  const app = new URL(admin);
  app.username = 'trot_app';
  app.password = appPassword;
  Object.assign(process.env, {
    E2E_READY: '1',
    NODE_ENV: 'development',
    TEST_ADMIN_DATABASE_URL: admin.href,
    TEST_DATABASE_URL: app.href,
    DATABASE_URL: app.href,
    SEED_PASSWORD: `E2e-${randomBytes(12).toString('base64url')}`,
    JWT_SECRET: randomBytes(48).toString('base64url'),
    PORT: String(API_PORT),
    CORS_ORIGINS: WEB_URL,
    WEB_URL,
    VITE_API_URL: API_URL,
    NOTIFY_EMAIL: 'log',
    NOTIFY_SMS: 'off',
    JOBS_INTERVAL_SECONDS: '0',
    AUTH_RATE_LIMIT: '10000',
    GENERAL_RATE_LIMIT: '100000',
    CUSTOMER_SELF_SERVICE: 'false',
    MFA_REQUIRED_ROLES: '',
    GOOGLE_CLIENT_ID: '',
    STORAGE_DRIVER: 'local',
    COOKIE_SECURE: 'false',
    PUBLIC_API_PATH: '',
    TRUST_PROXY: '0',
    DB_SSL: 'false',
  });
}
