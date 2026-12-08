import { expect, test } from '@playwright/test';
import pg from 'pg';
import { menu, signIn, STAFF } from './helpers.mjs';

test('a receptionist can sign in and sign out', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await expect(menu(page, 'Bookings')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('a wrong password does not get in', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(STAFF.reception);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('not-the-right-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0);
});

test('someone who is not signed in cannot open the bookings screen', async ({ page }) => {
  await page.goto('/bookings');
  await expect(page).toHaveURL(/\/login$/);
});

test('a coach is not offered the payments screen', async ({ page }) => {
  await signIn(page, STAFF.coach);
  await expect(menu(page, 'Payments')).toHaveCount(0);
  await page.goto('/money');
  // Typing the address by hand sends them back to the dashboard.
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payments' })).toHaveCount(0);
});

test('a coach can change their own password, and the new one works', async ({ page }) => {
  const oldPw = process.env.SEED_PASSWORD;
  const newPw = `Changed-${Date.now()}-pw`;
  const api = process.env.VITE_API_URL;
  await signIn(page, STAFF.coach);
  await page.goto('/security');
  await page.getByRole('button', { name: 'Change password' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change password' });
  await dialog.getByLabel(/^Current password/).fill(oldPw);
  await dialog.getByLabel(/^New password( \*)?$/).fill(newPw);
  await dialog.getByLabel(/^New password again/).fill(`${newPw}-different`);
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog).toContainText('not the same');
  await dialog.getByLabel(/^New password again/).fill(newPw);
  await dialog.getByRole('button', { name: 'Change password' }).click();
  // Changing it signs them out everywhere, this browser included.
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  const login = (password) => fetch(`${api}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: STAFF.coach, password }) });
  expect((await login(oldPw)).status).toBe(401);
  const res = await login(newPw);
  expect(res.status).toBe(200);
  const token = (await res.json()).accessToken;
  const refused = await fetch(`${api}/auth/change-password`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ currentPassword: newPw, newPassword: oldPw }) });
  expect(refused.status).toBe(400);
  // Put it back for the other tests. The old password is one of the last three, so this throwaway database forgets the history first.
  const db = new pg.Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
  await db.connect();
  await db.query("DELETE FROM password_history WHERE account_id = (SELECT id FROM accounts WHERE lower(email) = $1)", [STAFF.coach]);
  await db.end();
  const back = await fetch(`${api}/auth/change-password`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ currentPassword: newPw, newPassword: oldPw }) });
  expect(back.status).toBe(200);
});

test('the portal signs a person out after 30 minutes without activity, and says why', async ({ page }) => {
  await page.clock.install();
  await signIn(page, STAFF.reception);
  await page.clock.fastForward('29:00');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await page.clock.fastForward('02:00');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('You were signed out after 30 minutes without activity')).toBeVisible();
});
