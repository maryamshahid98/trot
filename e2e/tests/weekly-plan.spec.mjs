// Reception sells a package and books it weekly: tap a day and a free time, and the date appears by itself.
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { BRANCH, makeData } from '../data.mjs';
import { menu, signIn, STAFF } from './helpers.mjs';

test('book from the weekly plan', async ({ page }) => {
  const api = process.env.VITE_API_URL;
  const stamp = Date.now();
  const data = await makeData({ api, adminUrl: process.env.TEST_ADMIN_DATABASE_URL, password: process.env.SEED_PASSWORD, stamp });
  const call = async (path, token, body) => {
    const r = await fetch(api + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const out = await r.json();
    if (!r.ok) throw new Error(`${path} answered ${r.status} ${JSON.stringify(out)}`);
    return out;
  };
  const login = async (identifier) => (await call('/auth/login', null, { identifier, password: process.env.SEED_PASSWORD })).accessToken;
  const db = new pg.Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
  await db.connect();
  const ride = (await db.query('SELECT id FROM ride_types WHERE name = $1', [data.rideName])).rows[0].id;
  await db.end();
  await call('/package-types', await login('maha@example.test'), { branchId: BRANCH, name: `Plan ${stamp}`, classes: 3, priceMinor: 30000, coversRideTypeIds: [ride] });

  await signIn(page, STAFF.reception);
  await menu(page, 'Riders').click();
  await page.getByPlaceholder('Search name, mobile or email').fill(data.riderName);
  await page.getByRole('row').filter({ hasText: data.riderName }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Packages', { exact: true }).click();
  // Sell it: tap the package, tap how it was paid, and confirm the money.
  await dialog.getByRole('button', { name: 'Sell package' }).click();
  const sell = page.getByRole('dialog', { name: /Sell package/ });
  await sell.getByRole('radio', { name: `Plan ${stamp}` }).check({ force: true });
  await sell.getByRole('button', { name: 'Card at desk' }).click();
  await sell.getByRole('button', { name: 'Received AED 300.00. Sell' }).click();
  // The booking window opens by itself after a sale; this test books weekly instead.
  await page.getByRole('dialog', { name: /Book|booking/i }).last().getByRole('button', { name: /close/i }).first().click();
  await dialog.getByRole('button', { name: 'Book weekly' }).click();

  const plan = page.getByRole('dialog', { name: /Book weekly/ });
  // The slots made for the test start the day after tomorrow, at 08:00 club time.
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.now() + 2 * 86_400_000));
  await plan.getByRole('button', { name: weekday, exact: true }).click();
  await plan.getByRole('group', { name: `${weekday} time` }).getByRole('button', { name: '08:00' }).click();
  await plan.getByRole('button', { name: 'Fewer rides' }).click();
  await plan.getByRole('button', { name: 'Fewer rides' }).click();
  await expect(plan.locator('.plan-date')).toHaveCount(1);
  await plan.getByRole('button', { name: 'Book 1 ride' }).click();
  await expect(plan.getByRole('status')).toContainText('1 booked, 0 not booked');
});
