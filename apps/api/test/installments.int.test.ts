// Packages paid in parts: rides unlock as money comes in, the invoice stays open until the last part, and a discount comes off the total.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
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
  test('half the money unlocks half the rides, and the rest unlocks the rest', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(), amountMinor: 80000 });
    assert.equal(sold.status, 201, sold.text);
    assert.deepEqual([sold.body.totalMinor, sold.body.paidMinor, sold.body.dueMinor, sold.body.ridesUnlocked], [160000, 80000, 80000, 10]);
    assert.equal(await balanceOf(sold.body.id), 10);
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

  test('uneven parts never unlock more than was paid for, and the last one unlocks everything', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(3, 10000), amountMinor: 3000 });
    assert.equal(sold.body.ridesUnlocked, 0);
    assert.equal((await pay(sold.body.id, 3700)).body.ridesUnlocked, 2);
    assert.equal((await pay(sold.body.id, 3300)).body.ridesUnlocked, 3);
    assert.equal(await balanceOf(sold.body.id), 3);
  });

  test('a ride beyond what is paid for is refused, saying why', async () => {
    const riderId = await readyRider();
    const sold = await sell(riderId, { packageTypeId: await type(2, 10000), amountMinor: 5000 });
    const book = async () => post('/bookings', R.token, { occurrenceId: await makeClass({ startsAt: randomDay() + 8 * HOUR }), riderId, payWith: 'package', packageId: sold.body.id });
    assert.equal((await book()).status, 201);
    const refused = await book();
    assert.deepEqual(codes(refused), ['NO_PACKAGE_BALANCE'], refused.text);
    assert.match(refused.text, /next installment/);
    await pay(sold.body.id, 5000);
    assert.equal((await book()).status, 201);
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
    const special = await sell(riderId, { packageTypeId: await type(), discountMinor: 20000, amountMinor: 70000 });
    assert.deepEqual([special.body.totalMinor, special.body.dueMinor, special.body.ridesUnlocked], [140000, 70000, 10]);
    assert.deepEqual(codes(await sell(riderId, { packageTypeId: await type(), discountMinor: 160001 })), ['AMOUNT_MISMATCH']);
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
