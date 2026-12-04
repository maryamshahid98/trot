// A single ride sold as a rider package (migration 0056).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, randomDay, startApp, stopApp } from './helpers.ts';
import { codes, readyRider } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

let R: Awaited<ReturnType<typeof staff>>;
let M: Awaited<ReturnType<typeof staff>>;
before(async () => {
  await startApp();
  R = await staff('reception');
  M = await staff('manager');
});
after(stopApp);

describe('selling a single ride', () => {
  test('it is a rider package for that ride only, at the ride price less its discount, and is not on the price list', async () => {
    const ride = await post('/ride-types', M.token, { name: `Single ${Date.now()}`, priceMinor: 20000, discountPercent: 10, durationMinutes: 60 });
    assert.equal(ride.status, 201, ride.text);
    const riderId = await readyRider();
    const sold = await post(`/riders/${riderId}/packages`, R.token, { rideTypeId: ride.body.id, method: 'cash' });
    assert.equal(sold.status, 201, sold.text);
    assert.deepEqual([sold.body.totalMinor, sold.body.paidMinor, sold.body.ridesUnlocked], [18000, 18000, 1]);
    const mine = (await api('GET', `/riders/${riderId}/packages`, { token: R.token })).body.packages[0];
    assert.match(mine.number, /^RR-\d+$/);
    assert.deepEqual([mine.singleRide, mine.balance, mine.coversRideTypeIds, mine.priceMinor, mine.discountMinor], [true, 1, [ride.body.id], 20000, 2000]);

    // A second sale uses the same hidden row.
    assert.equal((await post(`/riders/${riderId}/packages`, R.token, { rideTypeId: ride.body.id, method: 'cash' })).status, 201);
    const list = (await api('GET', '/package-types?includeInactive=true', { token: M.token })).body.packageTypes as Json[];
    assert.ok(!list.some((p) => p.name === mine.name));
  });

  test('a single ride is not paid in parts', async () => {
    const ride = await post('/ride-types', M.token, { name: `Whole ${Date.now()}`, priceMinor: 20000, durationMinutes: 60 });
    const part = await post(`/riders/${await readyRider()}/packages`, R.token, { rideTypeId: ride.body.id, method: 'cash', amountMinor: 5000 });
    assert.equal(part.status, 422, part.text);
  });

  test('a package or a ride, one of the two', async () => {
    const riderId = await readyRider();
    assert.equal((await post(`/riders/${riderId}/packages`, R.token, { method: 'cash' })).status, 400);
    const unknown = await post(`/riders/${riderId}/packages`, R.token, { rideTypeId: '00000000-0000-0000-0000-00000000dead', method: 'cash' });
    assert.equal(unknown.status, 422, unknown.text);
  });
});

describe('cancelling a single ride paid at the desk', () => {
  /** Opens slots in an arena of its own and books one of them, paying for the single ride there and then. */
  async function paidRide() {
    const ride = await post('/ride-types', M.token, { name: `Desk ${Date.now()}-${Math.random()}`, priceMinor: 10000, durationMinutes: 60 });
    const arenaId: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,4) RETURNING id`, [BRANCH, `Refund arena ${Date.now()}-${Math.random()}`])).rows[0].id;
    const coach = (await staff('coach')).id;
    const day = new Date(randomDay()).toISOString().slice(0, 10);
    const opened = await post('/slots', R.token, { branchId: BRANCH, arenaId, from: day, to: day, startTime: '08:00', endTime: '10:00', coachIds: [coach] });
    assert.equal(opened.body.created, 2, opened.text);
    const slots = ((await api('GET', `/slots?branchId=${BRANCH}&from=${day}T00:00:00Z&to=${day}T23:59:00Z`, { token: R.token })).body.slots as Json[]).filter((s) => s.arenaId === arenaId);
    const riderId = await readyRider();
    const made = await post('/slots/bookings', R.token, { slotIds: [slots[0]!.id], riderId, rideTypeId: ride.body.id, payWith: 'single', method: 'cash' });
    assert.equal(made.body.results[0].status, 'confirmed', made.text);
    const pack = async () => (await api('GET', `/riders/${riderId}/packages`, { token: R.token })).body.packages[0] as Json;
    return { riderId, rideTypeId: ride.body.id as string, slots, bookingId: made.body.results[0].bookingId as string, pack };
  }
  const preview = async (id: string) => (await api('GET', `/bookings/${id}/cancel-preview`, { token: R.token })).body as Json;
  const toDecide = async (id: string) => ((await api('GET', `/bookings/money-due?branchId=${BRANCH}`, { token: M.token })).body.refunds as Json[] | undefined)?.find((x) => x.bookingId === id);
  const again = (w: Awaited<ReturnType<typeof paidRide>>, packageId: string) => post('/slots/bookings', R.token, { slotIds: [w.slots[1]!.id], riderId: w.riderId, rideTypeId: w.rideTypeId, payWith: 'package', packageId });

  test('the payment is shown, and after a full refund the ride cannot be booked', async () => {
    const w = await paidRide();
    const seen = await preview(w.bookingId);
    assert.deepEqual([seen.singleRide, seen.payment?.paidMinor, seen.payment?.returnedMinor], [true, 10000, 0]);
    assert.equal((await post(`/bookings/${w.bookingId}/cancel`, R.token, { cause: 'customer' })).status, 201);
    // Waiting on the Refunds list until the desk decides.
    assert.equal((await toDecide(w.bookingId))?.dueMinor, 10000);
    const refund = await post(`/receipts/${seen.payment.receiptId}/adjustments`, M.token, { kind: 'refund', amountMinor: 10000, reason: 'Cancelled' });
    assert.equal(refund.status, 201, refund.text);
    assert.equal(await toDecide(w.bookingId), undefined);
    const pack = await w.pack();
    assert.equal(pack.status, 'cancelled');
    const refused = await again(w, pack.id);
    assert.equal(refused.body.results?.[0]?.status ?? 'failed', 'failed', refused.text);
    assert.ok(codes(refused).length || /not active/i.test(refused.text), refused.text);
  });

  test('a part refund leaves the ride, and money follows it to the next booking', async () => {
    const w = await paidRide();
    const seen = await preview(w.bookingId);
    assert.equal((await post(`/bookings/${w.bookingId}/cancel`, R.token, { cause: 'customer' })).status, 201);
    assert.equal((await post(`/receipts/${seen.payment.receiptId}/adjustments`, M.token, { kind: 'refund', amountMinor: 4000, reason: 'Part' })).status, 201);
    const pack = await w.pack();
    assert.equal(pack.status, 'active');
    const next = await again(w, pack.id);
    assert.equal(next.body.results[0].status, 'confirmed', next.text);
    const moved = await preview(next.body.results[0].bookingId);
    assert.deepEqual([moved.payment?.paidMinor, moved.payment?.returnedMinor], [10000, 4000]);
    // The old booking no longer holds the money, so it is not listed as waiting for a refund.
    assert.equal(await toDecide(w.bookingId), undefined);
  });
});
