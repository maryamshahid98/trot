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
async function type(family: boolean, classes = 10) {
  return (await ctx.admin.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, valid_days, class_formats, family) VALUES ('00000000-0000-0000-0000-0000000000b1',$1,$2,100000,90,'{group}',$3) RETURNING id`, [`Fam ${Date.now()}-${n++}`, classes, family])).rows[0].id;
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
  test('a FAMILY package is bought once and any daughter can use it; the count is shared', async () => {
    const { parent, girls, rec } = await household();
    const sold = await post(`/riders/${girls[0]}/packages`, rec.token, { packageTypeId: await type(true), method: 'cash' });
    assert.equal(sold.status, 201, sold.text);
    const out: Json[] = [];
    for (let i = 0; i < 3; i++) out.push(await use(parent.token, await makeClass({ startsAt: soon(i) }), girls[i]!, sold.body.id));
    assert.deepEqual(out.map((r) => r.status), [201, 201, 201], out.map((r) => r.text).join(' | '));
    assert.equal(await balanceOf(sold.body.id), 7);
    const led = (await api('GET', `/packages/${sold.body.id}/ledger`, { token: parent.token })).body;
    const names = (await ctx.admin.query('SELECT id, full_name FROM riders WHERE id = ANY($1)', [girls])).rows;
    const nameOf = (id: string) => names.find((r: Json) => r.id === id)?.full_name;
    assert.deepEqual(led.entries.filter((e: Json) => e.reason === 'use').map((e: Json) => e.riderName), girls.map(nameOf), 'each use names the daughter');
    const mine = (await api('GET', '/riders/' + girls[1] + '/packages', { token: parent.token })).body.packages[0];
    assert.deepEqual([mine.family, mine.boughtFor], [true, nameOf(girls[0]!)]);
  });

  test('a SINGLE-RIDER package cannot be used for a sister', async () => {
    const { parent, girls, rec } = await household();
    const sold = await post(`/riders/${girls[0]}/packages`, rec.token, { packageTypeId: await type(false), method: 'cash' });
    const mine = await use(parent.token, await makeClass({ startsAt: soon(0) }), girls[0]!, sold.body.id);
    const sister = await use(parent.token, await makeClass({ startsAt: soon(1) }), girls[1]!, sold.body.id);
    assert.equal(mine.status, 201, mine.text);
    assert.equal(sister.status, 422, sister.text);
    assert.ok(codes(sister).includes('PACKAGE_NOT_FOUND'), JSON.stringify(codes(sister)));
  });

  test('separate packages: each daughter has her own count', async () => {
    const { parent, girls, rec } = await household();
    const pk: string[] = [];
    for (const g of girls) pk.push((await post(`/riders/${g}/packages`, rec.token, { packageTypeId: await type(false, 3), method: 'cash' })).body.id);
    for (let i = 0; i < 3; i++) assert.equal((await use(parent.token, await makeClass({ startsAt: soon(i) }), girls[i]!, pk[i]!)).status, 201);
    assert.deepEqual(await Promise.all(pk.map(balanceOf)), [2, 2, 2]);
  });

  test('a family package runs out for everyone together; a stranger cannot use it', async () => {
    const { parent, girls, rec } = await household();
    const sold = await post(`/riders/${girls[0]}/packages`, rec.token, { packageTypeId: await type(true, 2), method: 'cash' });
    const a = await use(parent.token, await makeClass({ startsAt: soon(0) }), girls[0]!, sold.body.id);
    const b = await use(parent.token, await makeClass({ startsAt: soon(1) }), girls[1]!, sold.body.id);
    const c = await use(parent.token, await makeClass({ startsAt: soon(2) }), girls[2]!, sold.body.id);
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.notEqual(c.status, 201, 'the family package is used up');
    const other = await customer();
    const stranger = await use(other.token, await makeClass({ startsAt: soon(3) }), other.riderId, sold.body.id);
    assert.notEqual(stranger.status, 201);
  });
});
