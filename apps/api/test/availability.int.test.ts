// Free times are worked out when asked: opening times, ride length, the place's capacity, a free coach and a free suitable horse.
// Nothing is made ahead; a slot is written when a time is booked.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeAccount, startApp, stopApp } from './helpers.ts';
import { readyRider } from './booking-helpers.ts';
import { customer, post, staff } from './flow-helpers.ts';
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
const uniq = (s: string) => `${s} ${Date.now()}-${n++}`;
/** A day far enough from other tests, inside the year that can be booked. */
const someDay = () => new Date(Date.now() + (20 + (n++ % 200)) * 86_400_000).toISOString().slice(0, 10);

async function arena(capacity: number, coaches = 1): Promise<string> {
  const id: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,$3) RETURNING id`, [BRANCH, uniq('Free arena'), capacity])).rows[0].id;
  await ctx.admin.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,'08:00','10:00')`, [id]);
  for (let i = 0; i < coaches; i++) await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2)`, [id, (await makeAccount({ role: 'coach' })).id]);
  return id;
}
async function rideType(arenaId: string | null, extra: Json = {}): Promise<string> {
  const made = await post('/ride-types', M.token, { branchId: BRANCH, name: uniq('Free ride'), durationMinutes: 60, priceMinor: 10000, ...(arenaId ? { anyArena: false, arenaIds: [arenaId] } : {}), ...extra });
  assert.equal(made.status, 201, made.text);
  return made.body.id as string;
}
const free = async (rideTypeId: string, day: string, riderId?: string, token = R.token) => {
  const res = await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${rideTypeId}&from=${day}&to=${day}${riderId ? `&riderId=${riderId}` : ''}`, { token });
  assert.equal(res.status, 200, res.text);
  return res.body.times as Json[];
};
const book = async (slotId: string, riderId: string, rideTypeId: string, token = R.token) => post(`/slots/${slotId}/bookings`, token, { riderId, rideTypeId, payWith: 'office' });
const slotCount = async (arenaId: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM slots WHERE arena_id = $1 AND open`, [arenaId])).rows[0].n as number;

describe('free times', () => {
  test('come from the opening times and ride length, and a slot is written only when one is booked', async () => {
    const arenaId = await arena(2);
    const type = await rideType(arenaId);
    const day = someDay();
    const times = await free(type, day);
    assert.equal(times.length, 2, JSON.stringify(times));
    assert.equal(await slotCount(arenaId), 0);

    const first = await readyRider();
    const made = await book(times[0]!.id, first, type);
    assert.equal(made.status, 201, made.text);
    assert.equal(await slotCount(arenaId), 1);

    const after = await free(type, day);
    assert.equal(after[0]!.places, 1);
    assert.ok(!after[0]!.id.includes('_'), 'the same slot is used again');
    assert.equal((await book(after[0]!.id, await readyRider(), type)).status, 201);
    assert.equal((await free(type, day)).length, 1, 'the arena is full at the first time');
    // The key of the time as it was first offered is refused once the place is full.
    assert.equal((await book(times[0]!.id, await readyRider(), type)).status, 422);
    // The rider already in is not offered that time again.
    assert.ok((await free(type, day, first)).every((t) => t.startsAt !== times[0]!.startsAt));
  });

  test('rides of different types and lengths share the arena capacity, each with a coach', async () => {
    const arenaId = await arena(1, 2);
    const long = await rideType(arenaId);
    const short = await rideType(arenaId, { durationMinutes: 30 });
    const day = someDay();
    assert.equal((await book((await free(long, day))[0]!.id, await readyRider(), long)).status, 201);
    const left = await free(short, day);
    assert.equal(left.length, 2, 'only the two half hours of the second hour: the first is full');
  });

  test('no coach, no time', async () => {
    const arenaId = await arena(4, 0);
    assert.equal((await free(await rideType(arenaId), someDay())).length, 0);
  });

  test('an outdoor ride is offered from its own opening times', async () => {
    const type = await rideType(null, { inArena: false, outdoorCapacity: 3 });
    const coach = (await staff('coach')).id;
    const day = someDay();
    assert.equal((await free(type, day)).length, 0);
    const url = `/ride-types/${type}/slot-schedule`;
    const body = { weekdays: [0, 1, 2, 3, 4, 5, 6], hours: [{ from: '12:00', to: '14:00' }], coachIds: [coach] };
    assert.equal((await post(url, R.token, body)).status, 403);
    assert.equal((await post(url, M.token, { ...body, coachIds: [] })).status, 400);
    assert.equal((await post(url, M.token, body)).status, 201);
    const times = await free(type, day);
    assert.equal(times.length, 2, JSON.stringify(times));
    assert.equal(times[0]!.places, 3);
    assert.equal((await book(times[0]!.id, await readyRider(), type)).status, 201);
    const saved = (await api('GET', `/ride-types/${type}`, { token: M.token })).body;
    assert.deepEqual(saved.slotPlan, { weekdays: body.weekdays, hours: body.hours, coachIds: [coach] });
    assert.equal((await post(url, M.token, { ...body, hours: [], coachIds: [] })).status, 201);
    assert.equal((await free(type, day)).length, 0);
  });

  test('a family sees and books free times for its own rider only', async () => {
    const arenaId = await arena(3);
    const type = await rideType(arenaId);
    const family = await customer();
    const token = family.token;
    const mine = family.riderId;
    const other = await readyRider();
    const day = someDay();

    assert.equal((await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${type}&from=${day}&to=${day}&riderId=${other}`, { token })).status, 404);
    const times = await free(type, day, mine, token);
    assert.equal(times.length, 2);
    assert.equal((await book(times[0]!.id, other, type, token)).status, 404);
    const made = await book(times[0]!.id, mine, type, token);
    assert.equal(made.status, 201, made.text);
    const kept = (await ctx.admin.query(`SELECT status, pay_at_session AS later FROM bookings WHERE id = $1`, [made.body.id])).rows[0];
    assert.deepEqual([kept.status, kept.later], ['pending_office_payment', true]);
  });
});
