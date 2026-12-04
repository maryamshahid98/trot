// A coach marks a class from Slots (one rider present, one absent, the rest at once), and a ride paid at the office shows a ride number.
// One class holds all three riders: a coach cannot have two classes at the same time.
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { BRANCH, makeData } from '../data.mjs';
import { menu, signIn, STAFF } from './helpers.mjs';

test('a coach marks a class: present, absent and everyone at once', async ({ page }) => {
  const api = process.env.VITE_API_URL;
  const stamp = Date.now();
  const data = await makeData({ api, adminUrl: process.env.TEST_ADMIN_DATABASE_URL, password: process.env.SEED_PASSWORD, stamp });
  const call = async (path, token, body) => {
    const r = await fetch(api + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json();
    if (!r.ok) throw new Error(`${path} answered ${r.status} ${JSON.stringify(out)}`);
    return out;
  };
  const token = (await call('/auth/login', null, { identifier: 'sara@example.test', password: process.env.SEED_PASSWORD })).accessToken;
  const others = [`Second Child ${stamp}`, `Third Child ${stamp}`];
  await call('/riders/families', token, {
    branchId: BRANCH,
    parent: { name: `Other Parent ${stamp}`, phone: `+9714${String(stamp).slice(-8)}`, allowLogin: false },
    children: others.map((fullName) => ({ fullName, dateOfBirth: '2014-03-01', weightKg: 36, level: 'beginner' })),
  });
  const names = [data.riderName, ...others];

  const db = new pg.Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
  await db.connect();
  const slot = (await db.query('SELECT s.id FROM slots s JOIN arenas a ON a.id = s.arena_id WHERE a.name = $1 ORDER BY lower(s.during) LIMIT 1', [data.arenaName])).rows[0].id;
  const ride = (await db.query('SELECT id FROM ride_types WHERE name = $1', [data.rideName])).rows[0].id;
  let number;
  for (const name of names) {
    const rider = (await db.query('SELECT id FROM riders WHERE full_name = $1', [name])).rows[0].id;
    const made = await call('/slots/bookings', token, { slotIds: [slot], riderId: rider, rideTypeId: ride, payWith: 'office', payAtSession: true });
    expect(made.results[0].status).toBe('pending_office_payment');
    await call(`/bookings/${made.results[0].bookingId}/payment`, token, { method: 'cash', amountMinor: made.results[0].priceMinor });
    number = (await call(`/bookings/register?branchId=${BRANCH}&riderId=${rider}`, token)).bookings[0].packageNumber;
    expect(number).toMatch(/^RR-\d+$/);
  }
  // Bookings are only taken ahead of time, so the ride is then moved to have just started.
  for (const table of ['slots', 'occurrences']) {
    await db.query(`UPDATE ${table} SET during = tstzrange(now() - interval '5 minutes', now() + interval '55 minutes') WHERE ${table === 'slots' ? 'id' : 'slot_id'} = $1`, [slot]);
  }
  await db.end();

  await signIn(page, STAFF.coach);
  await menu(page, 'Slots').click();
  await page.locator('.slot-tile').filter({ hasText: data.rideName }).click();
  const row = (name) => page.getByRole('dialog').getByRole('row').filter({ hasText: name });
  await expect(row(names[2])).toContainText(number);

  await row(names[0]).getByRole('button', { name: '✓ Present' }).click();
  await expect(row(names[0])).toContainText('Present');
  await row(names[1]).getByRole('button', { name: '✗ Absent' }).click();
  await expect(row(names[1])).toContainText('Absent');
  await page.getByRole('button', { name: 'Mark all present (1)' }).click();
  await page.getByRole('dialog', { name: 'Mark everyone present?' }).getByRole('button').last().click();
  await expect(row(names[2])).toContainText('Present');
  await expect(page.getByRole('button', { name: '✓ Present' })).toHaveCount(0);
});
