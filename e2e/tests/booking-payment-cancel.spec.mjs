// The main desk journey, in order: book a ride, take the money, cancel and refund. Each step starts from the one before.
import { expect, test } from '@playwright/test';
import { makeData } from '../data.mjs';
import { menu, signIn, STAFF } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

let data;
test.beforeAll(async () => {
  data = await makeData({ api: process.env.VITE_API_URL, adminUrl: process.env.TEST_ADMIN_DATABASE_URL, password: process.env.SEED_PASSWORD, stamp: Date.now() });
});

const bookingRow = (page) => page.getByRole('row').filter({ hasText: data.riderName });

test('book a ride for a child, paid at the desk', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Riders').click();
  await page.getByRole('button', { name: data.riderName }).click();
  await page.getByRole('tab', { name: 'Bookings' }).click();
  await page.getByRole('button', { name: 'Book sessions' }).click();

  const dialog = page.getByRole('dialog').last();
  // The only ride at this child's level may already be chosen.
  await dialog.getByRole('button', { name: data.rideName, exact: true }).click();
  await dialog.locator('.arena-times').filter({ hasText: data.arenaName }).getByRole('button').first().click();
  // Nothing bought yet, so it cannot go on until a payment is chosen.
  await expect(dialog.getByRole('button', { name: 'Review' })).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Cash · AED 100.00' }).check();
  await dialog.getByRole('button', { name: 'Review' }).click();
  await expect(dialog).toContainText('Have you received the money?');
  await dialog.getByRole('button', { name: 'Yes, paid. Book' }).click();

  await expect(dialog).toContainText('Booked and paid. Receipt');
});

test('cancel the booking', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Bookings').click();
  await expect(bookingRow(page)).toContainText('RR-');
  await bookingRow(page).getByRole('button').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Booking cancelled' })).toBeVisible();

  // The booking's window stays open and has a table of its own, so close it before looking at the list.
  const booking = page.getByRole('dialog');
  await expect(booking).toContainText('This booking was cancelled.');
  await booking.getByRole('button', { name: 'Close' }).click();
  await expect(booking).toHaveCount(0);
  await expect(bookingRow(page)).toContainText('Cancelled');
});
