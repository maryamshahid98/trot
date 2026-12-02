// The places of a ride are the places of its arena: an arena that holds 6 gives a ride of 6, one rider on each horse it can take out.
// A ride type has no number of riders of its own. Every test here runs in a branch of its own, with its own horses.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ctx, makeAccount, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { codes, HOUR } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;
/** A moment on the branch's clock (Dubai, UTC+4) on a given day (UTC midnight). */
const local = (day: number, hour: number) => new Date(day + (hour - 4) * HOUR).toISOString();
const ymd = (day: number) => new Date(day).toISOString().slice(0, 10);

/** A Dubai branch with a manager and an arena that holds `capacity`, open 08:00 to 09:00 (room for one hour-long ride), and `horses` horses. */
async function club(o: { capacity?: number; horses?: number; shared?: boolean; to?: string; ownCoach?: boolean } = {}) {
  const branch = await makeBranch();
  await ctx.admin.query(`UPDATE branches SET time_zone = 'Asia/Dubai' WHERE id = $1`, [branch]);
  const m = await staff('manager', [branch]);
  const coachId = (await makeAccount({ role: 'coach', branchIds: [branch] })).id;
  const arena = await post('/arenas', m.token, { branchId: branch, name: uniq('Beach route'), maxCapacity: o.capacity ?? 6, ...(o.ownCoach === false ? {} : { coachIds: [coachId] }), sharedUse: o.shared ?? false, hours: [{ from: '08:00', to: o.to ?? '09:00' }] });
  assert.equal(arena.status, 201, arena.text);
  for (let i = 0; i < (o.horses ?? 6); i++) assert.equal((await post('/horses', m.token, { branchId: branch, name: uniq('Horse'), levels: ['beginner', 'intermediate', 'advanced'] })).status, 201);
  return { branch, m, coachId, arenaId: arena.body.id as string, day: randomDay() };
}
type Club = Awaited<ReturnType<typeof club>>;
const rideType = async (branch: string, name: string): Promise<string> =>
  (await ctx.admin.query(`INSERT INTO ride_types (branch_id, name, price_minor, duration_minutes, min_level, any_arena) VALUES ($1,$2,30000,60,'beginner',true) RETURNING id`, [branch, uniq(name)])).rows[0].id;
const generate = (k: Club, body: Json) => post('/schedule/generate', k.m.token, { branchId: k.branch, arenaId: k.arenaId, from: ymd(k.day), to: ymd(k.day), ...body });
const rides = async (branch: string) =>
  (await ctx.admin.query(`SELECT o.id, o.capacity, o.status::text AS status, (SELECT count(*)::int FROM horse_assignments h WHERE h.occurrence_id = o.id) AS horses FROM occurrences o WHERE o.branch_id = $1 AND o.format = 'ride' ORDER BY lower(o.during)`, [branch])).rows;
/** A ride saved as a draft, with its own guide, so several can run at once. */
async function draft(k: Club, typeId: string, hour: number, capacity?: number) {
  const coachId = (await makeAccount({ role: 'coach', branchIds: [k.branch] })).id;
  return post('/rides', k.m.token, { rideTypeId: typeId, arenaId: k.arenaId, coachId, startsAt: local(k.day, hour), status: 'draft', ...(capacity !== undefined ? { capacity } : {}) });
}

describe('rides take the places of their arena', () => {
  test('an arena of 6 with 6 horses gives one ride of 6, each place with a horse', async () => {
    const k = await club();
    const type = await rideType(k.branch, 'Beach ride');
    const res = await generate(k, { rideTypeIds: [type] });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created.length, 1, 'one ride for the time slot');
    assert.equal(res.body.created[0].places, 6);
    assert.deepEqual((await rides(k.branch)).map((r) => [r.capacity, r.horses, r.status]), [[6, 6, 'published']]);
  });

  test('places follow the horses: with 4 free horses the ride opens with 4 of its 6', async () => {
    const k = await club({ horses: 4 });
    const type = await rideType(k.branch, 'Beach ride');
    const res = await generate(k, { rideTypeIds: [type] });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created[0].places, 4);
    assert.deepEqual((await rides(k.branch)).map((r) => [r.capacity, r.horses]), [[6, 4]]);
  });

  test('a bigger arena gives a bigger ride, with the same ride type', async () => {
    const small = await club({ capacity: 3, horses: 8 });
    const big = await club({ capacity: 8, horses: 8 });
    for (const k of [small, big]) {
      const type = await rideType(k.branch, 'Beach ride');
      assert.equal((await generate(k, { rideTypeIds: [type] })).status, 201);
    }
    assert.deepEqual((await rides(small.branch)).map((r) => [r.capacity, r.horses]), [[3, 3]]);
    assert.deepEqual((await rides(big.branch)).map((r) => [r.capacity, r.horses]), [[8, 8]]);
  });

  test('a ride type has no number of riders of its own', async () => {
    const k = await club();
    const made = await post('/ride-types', k.m.token, { branchId: k.branch, name: uniq('Kind'), anyArena: true, priceMinor: 100, durationMinutes: 60, capacity: 3 });
    assert.equal(made.status, 201, made.text);
    const one = (await api('GET', `/ride-types/${made.body.id}`, { token: k.m.token })).body;
    assert.equal(one.capacity, undefined);
    assert.equal((await api('PATCH', `/ride-types/${made.body.id}`, { token: k.m.token, body: { capacity: 3 } })).status, 400, 'there is nothing to change');
    const res = await generate(k, { rideTypeIds: [made.body.id] });
    assert.equal(res.body.created[0].places, 6, 'the 3 that was sent is ignored: the arena decides');
  });
});

describe('rides follow one another', () => {
  test('back to back with no break, and a break sent by an older client is ignored', async () => {
    const k = await club({ horses: 6, to: '11:00' });
    const type = await rideType(k.branch, 'Beach ride');
    const res = await generate(k, { rideTypeIds: [type], dryRun: true, breakMinutes: 90 });
    assert.equal(res.status, 201, res.text);
    const starts = [...res.body.created, ...res.body.skipped].map((s: Json) => new Date(Date.parse(s.startsAt) + 4 * HOUR).toISOString().slice(11, 16)).sort();
    assert.deepEqual(starts, ['08:00', '09:00', '10:00'], 'one hour each, back to back from 08:00 to 11:00');
  });
});

describe('rides of different types share the arena', () => {
  test('in an arena that can be shared, the rides at one time together fit the places', async () => {
    const k = await club({ shared: true, horses: 0, ownCoach: false });
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    assert.equal((await draft(k, beach, 8, 2)).status, 201);
    assert.equal((await draft(k, desert, 8, 4)).status, 201, '2 + 4 = 6');
    const over = await draft(k, beach, 8, 1);
    assert.equal(over.status, 422, over.text);
    assert.ok(codes(over).includes('ARENA_SHARED_FULL'), codes(over).join());
  });

  test('an arena that is not shared takes one ride at a time, whatever its places', async () => {
    const k = await club({ shared: false, horses: 0, ownCoach: false });
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    assert.equal((await draft(k, beach, 8, 2)).status, 201);
    const second = await draft(k, desert, 8, 2);
    assert.equal(second.status, 422, second.text);
  });

  test('a ride can never have more places than its arena holds', async () => {
    const k = await club({ horses: 0, ownCoach: false });
    const type = await rideType(k.branch, 'Beach ride');
    const over = await draft(k, type, 8, 7);
    assert.equal(over.status, 422);
    assert.deepEqual(codes(over), ['ARENA_CAPACITY']);
    const fewer = await draft(k, type, 8, 2);
    assert.equal(fewer.status, 201);
  });
});
