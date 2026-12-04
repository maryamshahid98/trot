// Package Adjust (what a ride takes from a package), rides that need their own package, and packages that do not expire.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, randomDay, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, DAY, HOUR, makeClass, makePackage, readyRider } from './booking-helpers.ts';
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

let n = 0;
const rideType = async (extra: Json = {}) => {
  const made = await post('/ride-types', M.token, { name: `Adjust ${Date.now()}-${n++}`, priceMinor: 15000, durationMinutes: 60, minLevel: 'beginner', minAgeYears: null, ...extra });
  assert.equal(made.status, 201, made.text);
  return made.body.id as string;
};
/** A published session of this ride type that takes `cost` from a package. */
const rideOf = async (rideTypeId: string, cost: number) => {
  const id = await makeClass({ startsAt: randomDay() + 8 * HOUR });
  await ctx.admin.query(`UPDATE occurrences SET format = 'ride', ride_type_id = $2, package_adjust = $3 WHERE id = $1`, [id, rideTypeId, cost]);
  return id;
};
const book = (occurrenceId: string, riderId: string, packageId: string) => post('/bookings', R.token, { occurrenceId, riderId, payWith: 'package', packageId });
const setDefault = (packageId: string, rideTypeId: string) =>
  ctx.admin.query(`UPDATE package_types SET covers_ride_type_ids = ARRAY[$2::uuid] WHERE id = (SELECT package_type_id FROM rider_packages WHERE id = $1)`, [packageId, rideTypeId]);

describe('Package Adjust', () => {
  test('a ride takes its Package Adjust, and cancelling gives the same back', async () => {
    const riderId = await readyRider();
    const pack = await makePackage(riderId, { balance: 5 });
    const made = await book(await rideOf(await rideType({ packageAdjust: 2 }), 2), riderId, pack);
    assert.equal(made.status, 201, made.text);
    assert.equal(await balanceOf(pack), 3);
    const cancelled = await post(`/bookings/${made.body.id}/cancel`, R.token, { cause: 'club' });
    assert.ok(cancelled.status < 300, cancelled.text);
    assert.equal(await balanceOf(pack), 5);
  });

  test('a ride that takes 2 is refused when only 1 is left', async () => {
    const riderId = await readyRider();
    const pack = await makePackage(riderId, { balance: 1 });
    const res = await book(await rideOf(await rideType({ packageAdjust: 2 }), 2), riderId, pack);
    assert.deepEqual(codes(res), ['NO_PACKAGE_BALANCE'], res.text);
    assert.equal(await balanceOf(pack), 1);
  });

  test('a ride type that needs its own package is paid only by it, and it pays for nothing else', async () => {
    const riderId = await readyRider();
    const jumping = await rideType({ ownPackageOnly: true });
    const normal = await rideType();
    const jumpPack = await makePackage(riderId, { balance: 5 });
    await setDefault(jumpPack, jumping);
    const normalPack = await makePackage(riderId, { balance: 5 });
    await setDefault(normalPack, normal);

    assert.deepEqual(codes(await book(await rideOf(jumping, 1), riderId, normalPack)), ['PACKAGE_RIDE_TYPE_MISMATCH']);
    assert.deepEqual(codes(await book(await rideOf(normal, 1), riderId, jumpPack)), ['PACKAGE_RIDE_TYPE_MISMATCH']);
    assert.equal((await book(await rideOf(jumping, 1), riderId, jumpPack)).status, 201);
  });

  test('a package pays only for the rides it lists, and one that lists none pays for any normal ride', async () => {
    const riderId = await readyRider();
    const own = await rideType();
    const other = await rideType();
    const pack = await makePackage(riderId, { balance: 5 });
    await setDefault(pack, own);
    assert.deepEqual(codes(await book(await rideOf(other, 1), riderId, pack)), ['PACKAGE_RIDE_TYPE_MISMATCH']);
    assert.equal(await balanceOf(pack), 5);
    assert.equal((await book(await rideOf(own, 1), riderId, pack)).status, 201);

    const any = await makePackage(riderId, { balance: 5 });
    assert.equal((await book(await rideOf(other, 1), riderId, any)).status, 201);
  });

  test('a package type can list ride types and have no expiry', async () => {
    const rideTypeId = await rideType();
    const made = await post('/package-types', M.token, { name: `Forever ${Date.now()}`, classes: 5, priceMinor: 50000, validDays: null, coversRideTypeIds: [rideTypeId] });
    assert.equal(made.status, 201, made.text);
    const listed = (await api('GET', '/package-types', { token: M.token })).body.packageTypes.find((t: Json) => t.id === made.body.id);
    assert.deepEqual([listed.validDays, listed.coversRideTypeIds], [null, [rideTypeId]]);

    const riderId = await readyRider();
    const sold = await post(`/riders/${riderId}/packages`, R.token, { packageTypeId: made.body.id, method: 'cash' });
    assert.equal(sold.status, 201, sold.text);
    assert.equal(sold.body.validUntil, null);
    const far = await makeClass({ startsAt: randomDay() + 400 * DAY + 8 * HOUR });
    await ctx.admin.query(`UPDATE occurrences SET format = 'ride', ride_type_id = $2 WHERE id = $1 AND branch_id = $3`, [far, rideTypeId, BRANCH]);
    const res = await book(far, riderId, sold.body.id);
    assert.equal(res.status, 201, res.text);
  });
});
