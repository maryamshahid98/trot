// The main desk journeys. First: book to pay later, take the money (receipt with VAT), cancel and refund.
// Then: book and pay at the desk, cancel and refund, and the refunded ride is gone. Each step starts from the one before.
import { expect, test } from '@playwright/test';
import { makeData } from '../data.mjs';
import { menu, signIn, STAFF } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

let data;
test.beforeAll(async () => {
  data = await makeData({ api: process.env.VITE_API_URL, adminUrl: process.env.TEST_ADMIN_DATABASE_URL, password: process.env.SEED_PASSWORD, stamp: Date.now() });
});

const rows = (page) => page.getByRole('row').filter({ hasText: data.riderName });

/** Opens the booking window for the child, chooses the ride, a time and how it is paid, and goes on to the confirmation. */
async function startBooking(page, payment) {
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
  await dialog.getByRole('radio', { name: payment }).check();
  await dialog.getByRole('button', { name: 'Review' }).click();
  return dialog;
}

async function cancelAndRefund(page) {
  await signIn(page, STAFF.reception);
  await menu(page, 'Bookings').click();
  await rows(page).filter({ hasText: 'Confirmed' }).getByRole('button').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  const cancel = page.getByRole('dialog').last();
  await expect(cancel).toContainText('Paid AED 100.00');
  await cancel.getByRole('combobox', { name: /Money already paid/ }).click();
  await page.getByRole('option', { name: 'Refund it' }).click();
  await cancel.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'refund of AED 100.00 recorded' })).toBeVisible();

  // The booking's window stays open and has a table of its own, so close it before looking at the list.
  const booking = page.getByRole('dialog');
  await expect(booking).toContainText('This booking was cancelled.');
  await booking.getByRole('button', { name: 'Close' }).click();
  await expect(booking).toHaveCount(0);
  await expect(rows(page).filter({ hasText: 'Confirmed' })).toHaveCount(0);
}

test('book a ride for a child, to pay later', async ({ page }) => {
  const dialog = await startBooking(page, 'Unpaid · AED 100.00');
  await dialog.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(dialog).toContainText('Unpaid: collect on arrival');
});

test('take the payment and issue a receipt with VAT', async ({ page }) => {
  await signIn(page, STAFF.reception);
  await menu(page, 'Payments').click();
  await page.getByRole('tab', { name: 'Outstanding payments' }).click();
  await rows(page).getByRole('button', { name: 'Take payment' }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();

  const receipt = page.getByRole('dialog', { name: 'Receipt' });
  await expect(receipt).toContainText(data.riderName);
  await expect(receipt).toContainText('AED 100.00 (including VAT AED 4.76)');
  await receipt.getByRole('button', { name: 'Close' }).click();
  await menu(page, 'Bookings').click();
  await expect(rows(page)).toContainText('Confirmed');
});

test('cancel it and refund the money', async ({ page }) => {
  await cancelAndRefund(page);
});

test('book a ride for a child, paid at the desk', async ({ page }) => {
  const dialog = await startBooking(page, 'Cash · AED 100.00');
  await expect(dialog).toContainText('Have you received the money?');
  await dialog.getByRole('button', { name: 'Yes, paid. Book' }).click();
  await expect(dialog).toContainText('Booked and paid. Receipt');
});

test('cancel the desk-paid ride, refund it, and it cannot be used again', async ({ page }) => {
  await cancelAndRefund(page);
  await menu(page, 'Riders').click();
  await page.getByRole('button', { name: data.riderName }).click();
  await page.getByRole('tab', { name: 'Packages' }).click();
  await expect(page.getByRole('dialog')).toContainText('Nothing bought yet.');
});
