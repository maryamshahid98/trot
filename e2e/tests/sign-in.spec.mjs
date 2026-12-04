import { expect, test } from '@playwright/test';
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
