// Rider PackageID as in the client sheet: one RP- number for packages and single rides, given when booked.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { readyRider } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

let R: Awaited<ReturnType<typeof staff>>;
let M: Awaited<ReturnType<typeof staff>>;
before(async () => {
  await startApp();
  R = await staff('reception');
  M = await staff('manager');
});
after(stopApp);

describe('Rider PackageID', () => {
  test('an unpaid ride has an RP- number at once, and keeps it when paid, refunded and cancelled', async () => {
    const ride = await post('/ride-types', M.token, { name: `Numbered ${Date.now()}`, priceMinor: 20000, durationMinutes: 60 });
    assert.equal(ride.status, 201, ride.text);
    const arenaId: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,4) RETURNING id`, [BRANCH, `Number arena ${Date.now()}`])).rows[0].id;
    const coach = (await staff('coach')).id;
    const day = new Date(randomDay()).toISOString().slice(0, 10);
    const opened = await post('/slots', R.token, { branchId: BRANCH, arenaId, from: day, to: day, startTime: '08:00', endTime: '09:00', coachIds: [coach] });
    assert.equal(opened.body.created, 1, opened.text);
    const slot = ((await api('GET', `/slots?branchId=${BRANCH}&from=${day}T00:00:00Z&to=${day}T23:59:00Z`, { token: R.token })).body.slots as Json[]).find((s) => s.arenaId === arenaId)!;
    const riderId = await readyRider();
    const made = await post('/slots/bookings', R.token, { slotIds: [slot.id], riderId, rideTypeId: ride.body.id, payWith: 'office' });
    const bookingId = made.body.results[0].bookingId as string;
    assert.ok(bookingId, made.text);
    const number = async () => ((await api('GET', `/riders/${riderId}/history`, { token: R.token })).body.bookings as Json[])[0]!.packageNumber as string;

    const given = await number();
    assert.match(given, /^RP-\d+$/);

    const paid = await post(`/bookings/${bookingId}/payment`, R.token, { method: 'cash', amountMinor: 20000 });
    assert.equal(paid.status, 201, paid.text);
    assert.equal(await number(), given);

    assert.equal((await post(`/bookings/${bookingId}/cancel`, R.token, { cause: 'club' })).status, 201);
    assert.equal((await post(`/receipts/${paid.body.receipt.id}/adjustments`, M.token, { kind: 'refund', amountMinor: 20000, reason: 'Cancelled' })).status, 201);
    assert.equal(await number(), given);
  });
});
