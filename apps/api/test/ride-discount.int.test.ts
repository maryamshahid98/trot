// A ride type has a discount in whole per cent, taken off its price when a ride is scheduled. There are no dated rates any more.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, at, BRANCH, ctx, makeAccount, makeArena, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { post, staff } from './flow-helpers.ts';

let M: Awaited<ReturnType<typeof staff>>;
before(async () => {
  await startApp();
  M = await staff('manager');
});
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
const patch = (path: string, body: unknown) => api('PATCH', path, { token: M.token, body });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;
const day = randomDay();

const makeType = async (body: Json = {}): Promise<string> => {
  const res = await post('/ride-types', M.token, { branchId: BRANCH, name: uniq('Beach ride'), priceMinor: 20000, durationMinutes: 60, anyArena: true, ...body });
  assert.equal(res.status, 201, res.text);
  return res.body.id as string;
};
/** A ride saved as a draft, in an arena and with a guide of its own so rides never clash. */
async function ride(typeId: string, hour: number) {
  const res = await post('/rides', M.token, { rideTypeId: typeId, arenaId: await makeArena(), coachId: (await makeAccount({ role: 'coach' })).id, startsAt: at(day, hour), status: 'draft' });
  assert.equal(res.status, 201, res.text);
  return res.body.id as string;
}
const priceOf = async (occurrenceId: string): Promise<number> => (await ctx.admin.query(`SELECT price_minor FROM occurrences WHERE id = $1`, [occurrenceId])).rows[0].price_minor;

describe('the discount of a ride type', () => {
  test('is none to begin with, and the price a rider pays is worked out from it', async () => {
    const plain = await get(`/ride-types/${await makeType()}`, M.token);
    assert.deepEqual([plain.body.discountPercent, plain.body.priceMinor, plain.body.finalPriceMinor], [0, 20000, 20000]);
    const tenOff = await get(`/ride-types/${await makeType({ discountPercent: 10 })}`, M.token);
    assert.deepEqual([tenOff.body.discountPercent, tenOff.body.priceMinor, tenOff.body.finalPriceMinor], [10, 20000, 18000]);
    const odd = await get(`/ride-types/${await makeType({ priceMinor: 10001, discountPercent: 15 })}`, M.token);
    assert.equal(odd.body.finalPriceMinor, 8501, 'rounded to the nearest fils: 8500.85');
    const listed = (await get('/ride-types', M.token)).body.rideTypes.find((t: Json) => t.id === tenOff.body.id);
    assert.deepEqual([listed.discountPercent, listed.finalPriceMinor], [10, 18000]);
  });

  test('a ride takes the price after the discount, and a later change leaves rides already scheduled alone', async () => {
    const type = await makeType({ discountPercent: 20 });
    const first = await ride(type, 8);
    assert.equal(await priceOf(first), 16000, 'AED 200 less 20%');
    assert.equal((await patch(`/ride-types/${type}`, { discountPercent: 50 })).status, 200);
    assert.equal(await priceOf(first), 16000, 'the ride already scheduled keeps its price');
    assert.equal(await priceOf(await ride(type, 9)), 10000, 'a new ride takes the new discount');
    assert.equal((await patch(`/ride-types/${type}`, { discountPercent: 0 })).status, 200);
    assert.equal(await priceOf(await ride(type, 10)), 20000, 'no discount: the full price');
    assert.equal((await patch(`/ride-types/${type}`, { discountPercent: 100 })).status, 200);
    assert.equal(await priceOf(await ride(type, 11)), 0, 'a whole discount is free');
  });

  test('is a whole number from 0 to 100, and a change is kept in the log with its old and new value', async () => {
    const type = await makeType();
    for (const discountPercent of [-1, 101, 10.5, '10', null, true]) {
      assert.equal((await post('/ride-types', M.token, { branchId: BRANCH, name: uniq('Bad'), priceMinor: 100, durationMinutes: 60, discountPercent })).status, 400, JSON.stringify(discountPercent));
      assert.equal((await patch(`/ride-types/${type}`, { discountPercent })).status, 400, JSON.stringify(discountPercent));
    }
    assert.equal((await get(`/ride-types/${type}`, M.token)).body.discountPercent, 0, 'nothing was changed by the refusals');
    const done = await patch(`/ride-types/${type}`, { discountPercent: 15 });
    assert.deepEqual(done.body.changed, ['discountPercent']);
    const log = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1 AND action = 'ride_type.update'`, [type])).rows[0].detail;
    assert.deepEqual(log.discountPercent, { from: 0, to: 15 });
    const staffOnly = await staff('reception');
    assert.equal((await api('PATCH', `/ride-types/${type}`, { token: staffOnly.token, body: { discountPercent: 90 } })).status, 403, 'only managers set a discount');
  });

  test('there are no dated rates any more', async () => {
    const type = await makeType();
    assert.equal((await post(`/ride-types/${type}/rates`, M.token, { fromDate: '2030-01-01', priceMinor: 100, durationMinutes: 60 })).status, 404);
    assert.equal((await api('DELETE', `/ride-types/${type}/rates/00000000-0000-0000-0000-000000000001`, { token: M.token })).status, 404);
    assert.equal((await get(`/ride-types/${type}`, M.token)).body.rates, undefined);
    assert.equal((await ctx.admin.query(`SELECT to_regclass('ride_rates') AS t`)).rows[0].t, null);
  });
});
