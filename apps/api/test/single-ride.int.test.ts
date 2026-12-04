// A single ride sold as a rider package (migration 0056).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, startApp, stopApp } from './helpers.ts';
import { readyRider } from './booking-helpers.ts';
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
