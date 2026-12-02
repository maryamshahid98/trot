// A package no longer says which kinds of class, which rides or which arenas it covers. It pays for any class or ride, and is limited only by
// its levels (and, as always, its balance, its expiry and the one-off rule).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ctx, randomDay, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, DAY, HOUR, makeClass, makePackage, readyRider } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

let R: Awaited<ReturnType<typeof staff>>;
before(async () => {
  await startApp();
  R = await staff('reception');
});
after(stopApp);

const book = (occurrenceId: string, riderId: string, packageId: string) => post('/bookings', R.token, { occurrenceId, riderId, payWith: 'package', packageId });

describe('what a package can pay for', () => {
  test('any kind of class, in any arena', async () => {
    const riderId = await readyRider();
    const pack = await makePackage(riderId, { balance: 6 });
    const day = randomDay();
    const formats = ['private', 'semi_private', 'group', 'open_riding', 'assessment', 'camp'];
    for (const [i, format] of formats.entries()) {
      const occurrenceId = await makeClass({ startsAt: day + i * DAY + 8 * HOUR, format, capacity: format === 'private' ? 1 : 3 });
      const res = await book(occurrenceId, riderId, pack);
      assert.equal(res.status, 201, `${format}: ${res.text}`);
    }
    assert.equal(await balanceOf(pack), 0, 'one class used for each');
  });

  test('a class that is paid for by itself still cannot use a package', async () => {
    const riderId = await readyRider();
    const pack = await makePackage(riderId, { balance: 3 });
    const occurrenceId = await makeClass({ startsAt: randomDay() + 8 * HOUR, format: 'trial' });
    await ctx.admin.query(`UPDATE occurrences SET single_visit = true WHERE id = $1`, [occurrenceId]);
    assert.ok(codes(await book(occurrenceId, riderId, pack)).includes('SINGLE_VISIT_NO_PACKAGE'));
    assert.equal(await balanceOf(pack), 3);
  });

  test('its levels still limit it, and the time of day does not', async () => {
    const riderId = await readyRider();
    const forAdvanced = await makePackage(riderId, { balance: 3, levels: ['advanced'] });
    const beginner = await makeClass({ startsAt: randomDay() + 8 * HOUR, minLevel: 'beginner' });
    assert.deepEqual(codes(await book(beginner, riderId, forAdvanced)), ['PACKAGE_LEVEL_MISMATCH']);
    const anyTime = await makePackage(riderId, { balance: 3 });
    const late = await makeClass({ startsAt: randomDay() + 14 * HOUR }); // the late afternoon on the club's clock
    assert.equal((await book(late, riderId, anyTime)).status, 201, 'any time of day');
    assert.equal(await balanceOf(anyTime), 2);
  });

  test('a package type is made with a name, classes, a price and days, and no coverage', async () => {
    const m = await staff('manager');
    const made = await post('/package-types', m.token, { name: `Any ${Date.now()}`, classes: 4, priceMinor: 40000, validDays: 60, classFormats: ['private'], rideTypeIds: [], arenaIds: [] });
    assert.equal(made.status, 201, made.text);
    const row = (await api('GET', '/package-types', { token: m.token })).body.packageTypes.find((t: { id: string }) => t.id === made.body.id);
    assert.deepEqual([row.classFormats, row.rideTypeIds, row.arenaIds], [undefined, undefined, undefined], 'what was sent is ignored');
    const cols = (await ctx.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'package_types' AND column_name IN ('class_formats','ride_type_ids','arena_ids')`)).rows;
    assert.deepEqual(cols, []);
  });
});
