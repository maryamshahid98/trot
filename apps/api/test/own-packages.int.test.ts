// A package belongs to the rider it was sold to. A parent with several daughters buys one for each: a package is never shared.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ctx, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, DAY, makeClass, readyRider } from './booking-helpers.ts';
import { customer, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

const soon = (n: number) => Date.now() + (7 + n) * DAY;
let n = 0;
async function type(classes = 10) {
  return (await ctx.admin.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, valid_days) VALUES ('00000000-0000-0000-0000-0000000000b1',$1,$2,100000,90) RETURNING id`, [`Pack ${Date.now()}-${n++}`, classes])).rows[0].id;
}
/** One parent with three daughters, all linked to the parent's account. */
async function household() {
  const parent = await customer();
  const girls = [parent.riderId];
  for (let i = 0; i < 2; i++) {
    const r = await readyRider();
    await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [parent.id, r]);
    girls.push(r);
  }
  await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [parent.id, parent.riderId]);
  return { parent, girls, rec: await staff() };
}
const use = (token: string, occ: string, rider: string, pkg: string) => post('/bookings', token, { occurrenceId: occ, riderId: rider, payWith: 'package', packageId: pkg });

describe('one parent, three daughters', () => {
  test('a package cannot be used for a sister, even by the same parent', async () => {
    const { parent, girls, rec } = await household();
    const sold = await post(`/riders/${girls[0]}/packages`, rec.token, { packageTypeId: await type(), method: 'cash' });
    const mine = await use(parent.token, await makeClass({ startsAt: soon(0) }), girls[0]!, sold.body.id);
    const sister = await use(parent.token, await makeClass({ startsAt: soon(1) }), girls[1]!, sold.body.id);
    assert.equal(mine.status, 201, mine.text);
    assert.equal(sister.status, 422, sister.text);
    assert.ok(codes(sister).includes('PACKAGE_NOT_FOUND'), JSON.stringify(codes(sister)));
    assert.equal(await balanceOf(sold.body.id), 9, 'only the one class used');
  });

  test('separate packages: each daughter has her own count', async () => {
    const { parent, girls, rec } = await household();
    const pk: string[] = [];
    for (const g of girls) pk.push((await post(`/riders/${g}/packages`, rec.token, { packageTypeId: await type(3), method: 'cash' })).body.id);
    for (let i = 0; i < 3; i++) assert.equal((await use(parent.token, await makeClass({ startsAt: soon(i) }), girls[i]!, pk[i]!)).status, 201);
    assert.deepEqual(await Promise.all(pk.map(balanceOf)), [2, 2, 2]);
  });

  test('a rider’s packages are listed under that rider only, not under her sisters', async () => {
    const { parent, girls, rec } = await household();
    const sold = await post(`/riders/${girls[0]}/packages`, rec.token, { packageTypeId: await type(), method: 'cash' });
    const of = async (rider: string) => (await api('GET', `/riders/${rider}/packages`, { token: parent.token })).body.packages as Json[];
    assert.deepEqual((await of(girls[0]!)).map((p) => p.id), [sold.body.id]);
    assert.deepEqual(await of(girls[1]!), []);
    assert.deepEqual(await of(girls[2]!), []);
    const row = (await of(girls[0]!))[0]!;
    assert.deepEqual([row.family, row.boughtFor], [undefined, undefined]);
  });

  test('a package type cannot be made shared, and has no time-of-day window', async () => {
    const m = await staff('manager');
    const made = await post('/package-types', m.token, { name: `Plain ${Date.now()}`, classes: 4, priceMinor: 40000, validDays: 60, family: true, fromTime: '06:00', toTime: '08:00' });
    assert.equal(made.status, 201, made.text);
    const row = (await api('GET', '/package-types', { token: m.token })).body.packageTypes.find((t: Json) => t.id === made.body.id);
    assert.deepEqual([row.family, row.fromTime, row.toTime], [undefined, undefined, undefined], 'what was sent is ignored');
    const cols = (await ctx.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'package_types' AND column_name IN ('family','from_time','to_time')`)).rows;
    assert.deepEqual(cols, []);
  });
});
