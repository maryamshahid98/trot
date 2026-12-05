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

test('book a ride for a child, to be paid at the office', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Riders').click();
  await page.getByRole('button', { name: data.riderName }).click();
  await page.getByRole('tab', { name: 'Bookings' }).click();
  await page.getByRole('button', { name: 'Book sessions' }).click();

  const dialog = page.getByRole('dialog').last();
  await expect(dialog.getByRole('button', { name: 'Book', exact: true })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Ride Type *' }).click();
  await page.getByRole('option', { name: `${data.rideName} · AED 100.00` }).click();
  // The date field drops down the calendar: the second date with free times, as today's may be over.
  await dialog.getByRole('button', { name: /^Date/ }).click();
  await dialog.getByRole('button', { name: /free times?$/ }).and(dialog.locator(':enabled')).nth(1).click();
  await dialog.locator('label').filter({ hasText: data.arenaName }).first().getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Book', exact: true }).click();

  await expect(dialog).toContainText('Take the payment now to keep it.');
});

test('take the payment and issue a receipt', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Payments').click();
  await page.getByRole('tab', { name: 'Outstanding payments' }).click();
  await expect(page.getByRole('main')).toContainText('Still to collect: AED 100.00');
  await bookingRow(page).getByRole('button', { name: 'Take payment' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();

  const receipt = page.getByRole('dialog', { name: 'Receipt' });
  await expect(receipt).toContainText(data.riderName);
  await expect(receipt).toContainText('AED 100.00 (including VAT AED 4.76)');
  await expect(page.getByRole('main')).toContainText('Nothing is waiting to be paid.');

  await receipt.getByRole('button', { name: 'Close' }).click();
  await menu(page, 'Bookings').click();
  await expect(bookingRow(page)).toContainText('Confirmed');
});

test('cancel the booking and refund the money', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Bookings').click();
  await bookingRow(page).getByRole('button').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  const cancel = page.getByRole('dialog').last();
  await cancel.getByRole('combobox', { name: /Money already paid/ }).click();
  await page.getByRole('option', { name: 'Refund it' }).click();
  await cancel.getByRole('button', { name: 'Cancel booking' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'refund of AED 100.00 recorded' })).toBeVisible();

  // The booking's window stays open and has a table of its own, so close it before looking at the list.
  const booking = page.getByRole('dialog');
  await expect(booking).toContainText('This booking was cancelled.');
  await booking.getByRole('button', { name: 'Close' }).click();
  await expect(booking).toHaveCount(0);
  await expect(bookingRow(page)).toContainText('Cancelled');
});
