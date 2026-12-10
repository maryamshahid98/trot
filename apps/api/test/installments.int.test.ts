// Packages paid in parts: all the rides can be booked from the first payment, the invoice stays open until the last part, and a discount comes off the total.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { api, BRANCH, ctx, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, HOUR, makeClass, readyRider } from './booking-helpers.ts';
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
/** 20 rides for 1,600.00 unless said otherwise. */
async function type(classes = 20, price = 160000, discount = 0): Promise<string> {
  return (
    await ctx.admin.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, discount_minor, valid_days) VALUES ($1,$2,$3,$4,$5,NULL) RETURNING id`, [
      BRANCH, `Parts ${Date.now()}-${n++}`, classes, price, discount,
    ])
  ).rows[0].id;
}
const sell = (riderId: string, body: Json, token = R.token) => post(`/riders/${riderId}/packages`, token, { method: 'cash', ...body });
const pay = (packageId: string, amountMinor: number, token = R.token) => post(`/packages/${packageId}/payment`, token, { method: 'cash', amountMinor });
const get = (path: string) => api('GET', path, { token: R.token });
const of = async (riderId: string, id: string) => (await get(`/riders/${riderId}/packages`)).body.packages.find((p: Json) => p.id === id);
const invoiceOf = async (id: string) => (await ctx.admin.query(`SELECT status, gross_minor AS gross FROM invoices WHERE rider_package_id = $1`, [id])).rows[0];

describe('installments', () => {
  test('half the money gives all the rides, with the rest still owed', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(), amountMinor: 80000 });
    assert.equal(sold.status, 201, sold.text);
    assert.deepEqual([sold.body.totalMinor, sold.body.paidMinor, sold.body.dueMinor, sold.body.ridesUnlocked], [160000, 80000, 80000, 20]);
    assert.equal(await balanceOf(sold.body.id), 20);
    assert.deepEqual(await invoiceOf(sold.body.id), { status: 'issued', gross: 160000 });

    const account = (await get(`/riders/${riderId}/account`)).body;
    assert.deepEqual([account.balanceMinor, account.unpaidInvoicesMinor], [80000, 80000]);
    const due = (await get('/bookings/money-due')).body.packages.find((p: Json) => p.packageId === sold.body.id);
    assert.equal(due.dueMinor, 80000);

    const rest = await pay(sold.body.id, 80000);
    assert.equal(rest.status, 201, rest.text);
    assert.deepEqual([rest.body.dueMinor, rest.body.ridesUnlocked], [0, 20]);
    assert.equal(await balanceOf(sold.body.id), 20);
    assert.equal((await invoiceOf(sold.body.id)).status, 'paid');
    const after_ = (await get(`/riders/${riderId}/account`)).body;
    assert.deepEqual([after_.balanceMinor, after_.unpaidInvoicesMinor], [0, 0]);
    assert.deepEqual(codes(await pay(sold.body.id, 100)), ['ALREADY_PAID']);
  });

  test('every ride of a part-paid package can be booked, and paying the rest adds none', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(2, 10000), amountMinor: 100 });
    assert.equal(sold.body.ridesUnlocked, 2);
    const book = async () => post('/bookings', R.token, { occurrenceId: await makeClass({ startsAt: randomDay() + 8 * HOUR }), riderId, payWith: 'package', packageId: sold.body.id });
    assert.equal((await book()).status, 201);
    assert.equal((await book()).status, 201);
    assert.deepEqual(codes(await book()), ['NO_PACKAGE_BALANCE']);
    assert.equal((await pay(sold.body.id, 9900)).body.ridesUnlocked, 2);
    assert.equal(await balanceOf(sold.body.id), 0);
  });

  test('a package part-paid under the old rule is given the rest of its rides', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(10, 100000), amountMinor: 50000 });
    // As it was before: only the rides the money had paid for.
    await ctx.admin.query(`INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key) VALUES ($1, -5, 'purchase', 'test:old-rule')`, [sold.body.id]);
    const migration = readFileSync(new URL('../../../db/migrations/0060_all_package_rides.sql', import.meta.url), 'utf8');
    await ctx.admin.query(migration);
    await ctx.admin.query(migration);
    assert.equal(await balanceOf(sold.body.id), 10);
  });

  test('more than is owed, nothing at all, and two payments at once cannot overpay', async () => {
    const riderId = await readyRider();
    const packageTypeId = await type();
    assert.deepEqual(codes(await sell(riderId, { packageTypeId, amountMinor: 160001 })), ['AMOUNT_MISMATCH']);
    assert.deepEqual(codes(await sell(riderId, { packageTypeId, amountMinor: 0 })), ['AMOUNT_MISMATCH']);
    const sold = await sell(riderId, { packageTypeId, amountMinor: 100000 });
    assert.deepEqual(codes(await pay(sold.body.id, 60001)), ['AMOUNT_MISMATCH']);
    assert.deepEqual(codes(await pay(sold.body.id, 0)), ['AMOUNT_MISMATCH']);
    const both = await Promise.all([pay(sold.body.id, 60000), pay(sold.body.id, 60000)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], both.map((r) => r.text).join(' '));
    assert.equal((await of(riderId, sold.body.id)).paidMinor, 160000);
    assert.equal((await pay(sold.body.id, 100, (await staff('coach')).token)).status, 403);
    assert.equal((await pay(sold.body.id, 100, (await staff('reception', [await makeBranch()])).token)).status, 404);
  });

  test('a discount comes off the total, from the package or from the sale', async () => {
    const riderId = await readyRider();
    const standard = await sell(riderId, { packageTypeId: await type(20, 160000, 10000) });
    assert.deepEqual([standard.body.totalMinor, standard.body.dueMinor, standard.body.ridesUnlocked], [150000, 0, 20]);
    const second = await readyRider();
    const special = await sell(second, { packageTypeId: await type(), discountMinor: 20000, amountMinor: 70000 });
    assert.deepEqual([special.body.totalMinor, special.body.dueMinor, special.body.ridesUnlocked], [140000, 70000, 20]);
    assert.deepEqual(codes(await sell(await readyRider(), { packageTypeId: await type(), discountMinor: 160001 })), ['AMOUNT_MISMATCH']);
  });

  test('one package at a time: the next is sold only once the first is used up, expired or cancelled', async () => {
    const riderId = await readyRider();
    const first = await sell(riderId, { packageTypeId: await type(2, 20000), amountMinor: 10000 });
    const again = async () => sell(riderId, { packageTypeId: await type() });
    const refused = await again();
    assert.equal(refused.status, 409, refused.text);
    assert.deepEqual(codes(refused), ['PACKAGE_IN_USE']);
    assert.equal((await of(riderId, first.body.id)).inUse, true);
    // Both its rides are gone, but money is still owed.
    await post(`/packages/${first.body.id}/adjust`, M.token, { delta: -2, reason: 'Used' });
    assert.deepEqual(codes(await again()), ['PACKAGE_IN_USE']);
    await pay(first.body.id, 10000);
    assert.equal((await of(riderId, first.body.id)).inUse, false);
    const next = await again();
    assert.equal(next.status, 201, next.text);

    await ctx.admin.query(`UPDATE rider_packages SET valid_until = now() - interval '1 day' WHERE id = $1`, [next.body.id]);
    const third = await again();
    assert.equal(third.status, 201, third.text);
    await post(`/packages/${third.body.id}/status`, M.token, { status: 'frozen', reason: 'Injury' });
    assert.deepEqual(codes(await again()), ['PACKAGE_IN_USE']);
    await post(`/packages/${third.body.id}/status`, M.token, { status: 'cancelled', reason: 'Changed plan' });
    assert.equal((await again()).status, 201);
  });

  test('a ride booked but not yet ridden is not used up', async () => {
    const riderId = await readyRider();
    const first = await sell(riderId, { packageTypeId: await type(1, 10000) });
    const occurrenceId = await makeClass({ startsAt: randomDay() + 8 * HOUR });
    const booked = await post('/bookings', R.token, { occurrenceId, riderId, payWith: 'package', packageId: first.body.id });
    assert.equal(booked.status, 201, booked.text);
    assert.equal(await balanceOf(first.body.id), 0);
    assert.deepEqual(codes(await sell(riderId, { packageTypeId: await type() })), ['PACKAGE_IN_USE']);
  });

  test('money stays owed after a package expires, until it is paid or the package is cancelled', async () => {
    const expire = async (id: string) => {
      await ctx.admin.query(`UPDATE rider_packages SET valid_until = now() - interval '1 day' WHERE id = $1`, [id]);
      assert.equal((await post('/jobs/expiry', M.token, {})).status, 200);
      assert.equal((await ctx.admin.query(`SELECT status FROM rider_packages WHERE id = $1`, [id])).rows[0].status, 'expired');
    };
    const riderId = await readyRider();
    const first = await sell(riderId, { packageTypeId: await type(), amountMinor: 10000 });
    await expire(first.body.id);
    assert.equal((await invoiceOf(first.body.id)).status, 'issued');
    assert.equal((await get('/bookings/money-due')).body.packages.find((p: Json) => p.packageId === first.body.id)?.dueMinor, 150000);
    const refused = await sell(riderId, { packageTypeId: await type() });
    assert.deepEqual(codes(refused), ['PACKAGE_IN_USE'], refused.text);
    assert.match(refused.text, /still owed/);
    const paid = await pay(first.body.id, 150000);
    assert.equal(paid.status, 201, paid.text);
    assert.equal(await balanceOf(first.body.id), 0, 'no rides come back');
    assert.equal((await invoiceOf(first.body.id)).status, 'paid');

    const second = await sell(riderId, { packageTypeId: await type(), amountMinor: 10000 });
    assert.equal(second.status, 201, second.text);
    await expire(second.body.id);
    const off = await post(`/packages/${second.body.id}/status`, M.token, { status: 'cancelled', reason: 'Written off' });
    assert.equal(off.status, 201, off.text);
    assert.equal((await invoiceOf(second.body.id)).status, 'voided');
    assert.equal((await sell(riderId, { packageTypeId: await type() })).status, 201);
  });

  test('a large extra discount needs a manager', async () => {
    const riderId = await readyRider();
    const packageTypeId = await type();
    const refused = await sell(riderId, { packageTypeId, discountMinor: 60000 });
    assert.equal(refused.status, 403, refused.text);
    assert.equal((await sell(riderId, { packageTypeId, discountMinor: 60000 }, M.token)).status, 201);
  });

  test('cancelling a part-paid package stops the rest being owed, and it takes no more money', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(), amountMinor: 80000 });
    const cancelled = await post(`/packages/${sold.body.id}/status`, M.token, { status: 'cancelled', reason: 'Family moved away' });
    assert.equal(cancelled.status, 201, cancelled.text);
    assert.equal((await invoiceOf(sold.body.id)).status, 'voided');
    assert.equal((await of(riderId, sold.body.id)).dueMinor, 0);
    assert.equal((await pay(sold.body.id, 80000)).status, 409);
    // What was paid stays on the account as the family's credit.
    assert.equal((await get(`/riders/${riderId}/account`)).body.balanceMinor, -80000);
  });
});
