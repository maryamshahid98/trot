// A horse can work at several levels (a beginner and intermediate horse), and can be approved for certain types of ride only
// (a beach and desert horse). A horse with no ride types listed can do any ride. Every test here runs in a branch of its own.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, at, ctx, makeAccount, makeArena, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { codes, HOUR, makeClass } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
const patch = (path: string, token: string | undefined, body: unknown) => api('PATCH', path, { token, body });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;

/** A branch with a manager, a coach and an arena of its own. */
async function club() {
  const branch = await makeBranch();
  const m = await staff('manager', [branch]);
  const coachId = (await makeAccount({ role: 'coach', branchIds: [branch] })).id;
  const arenaId = await makeArena(branch);
  return { branch, m, coachId, arenaId, day: randomDay() };
}
type Club = Awaited<ReturnType<typeof club>>;
const horse = async (k: Club, body: Json = {}) => {
  const res = await post('/horses', k.m.token, { branchId: k.branch, name: uniq('Horse'), levels: ['beginner', 'intermediate', 'advanced'], ...body });
  assert.equal(res.status, 201, res.text);
  return res.body.id as string;
};
const rideType = async (branch: string, name: string): Promise<string> =>
  (await ctx.admin.query(`INSERT INTO ride_types (branch_id, name, price_minor, duration_minutes, min_level) VALUES ($1,$2,11500,60,'beginner') RETURNING id`, [branch, uniq(name)])).rows[0].id;
/** A ride of the given type, saved as a draft so it can be given horses straight away. */
async function ride(k: Club, typeId: string, hour: number) {
  const res = await post('/rides', k.m.token, { rideTypeId: typeId, arenaId: k.arenaId, coachId: k.coachId, startsAt: at(k.day, hour), status: 'draft' });
  assert.equal(res.status, 201, res.text);
  return res.body.id as string;
}
const give = (occurrenceId: string, token: string, horseId: string, extra: Json = {}) => post(`/schedule/${occurrenceId}/horses`, token, { horseId, ...extra });

describe('a horse with several levels', () => {
  test('is saved with all its levels, in order, and they can be changed together', async () => {
    const m = await staff('manager');
    const made = await post('/horses', m.token, { name: uniq('Multi'), levels: ['intermediate', 'beginner'] });
    assert.equal(made.status, 201, made.text);
    const read = async () => (await get(`/horses/${made.body.id}`, m.token)).body;
    let h = await read();
    assert.deepEqual(h.levels, ['beginner', 'intermediate']);
    assert.deepEqual(h.suitableLevels, ['beginner', 'intermediate'], 'it carries riders of both levels');
    assert.equal(h.level, undefined, 'there is no single level any more');
    assert.equal((await patch(`/horses/${made.body.id}`, m.token, { levels: ['advanced', 'intermediate'] })).status, 200);
    h = await read();
    assert.deepEqual([h.levels, h.suitableLevels], [['intermediate', 'advanced'], ['intermediate', 'advanced']]);
    assert.equal((await patch(`/horses/${made.body.id}`, m.token, { notes: 'Calm' })).status, 200);
    assert.deepEqual((await read()).levels, ['intermediate', 'advanced'], 'changing something else leaves the levels alone');
  });

  test('at least one level, each only once, and only real levels', async () => {
    const m = await staff('manager');
    const made = await post('/horses', m.token, { name: uniq('Levels'), levels: ['beginner'] });
    assert.equal(made.status, 201);
    for (const levels of [[], ['wizard'], ['beginner', 'beginner'], 'beginner', [1]]) {
      assert.equal((await post('/horses', m.token, { name: uniq('Bad'), levels })).status, 400, JSON.stringify(levels));
      assert.equal((await patch(`/horses/${made.body.id}`, m.token, { levels })).status, 400, JSON.stringify(levels));
    }
    assert.equal((await post('/horses', m.token, { name: uniq('None') })).status, 400, 'a horse needs a level');
    assert.deepEqual((await get(`/horses/${made.body.id}`, m.token)).body.levels, ['beginner'], 'nothing was changed by the refusals');
  });

  test('the older spellings, one level or suitableLevels, still work', async () => {
    const m = await staff('manager');
    const one = await post('/horses', m.token, { name: uniq('One'), level: 'advanced' });
    assert.deepEqual((await get(`/horses/${one.body.id}`, m.token)).body.levels, ['advanced']);
    const old = await post('/horses', m.token, { name: uniq('Old'), suitableLevels: ['beginner', 'advanced'] });
    assert.deepEqual((await get(`/horses/${old.body.id}`, m.token)).body.levels, ['beginner', 'advanced']);
  });

  test('riders are the riders of all its levels, and where limits differ the strictest applies', async () => {
    const k = await club();
    const put = (level: string, body: Json) => api('PUT', `/horse-levels/${level}`, { token: k.m.token, body: { branchId: k.branch, ...body } });
    assert.equal((await put('beginner', { riderLevels: ['beginner'], maxRiderWeightKg: 60, minRiderAge: 6, maxSessionsPerDay: 3 })).status, 200);
    assert.equal((await put('intermediate', { riderLevels: ['intermediate', 'advanced'], maxRiderWeightKg: 80, minRiderAge: 10, maxSessionsPerDay: 4 })).status, 200);
    const id = await horse(k, { levels: ['beginner', 'intermediate'] });
    const read = async () => (await get(`/horses/${id}`, k.m.token)).body;
    let h = await read();
    assert.deepEqual(h.suitableLevels, ['beginner', 'intermediate', 'advanced'], 'the riders of both levels');
    assert.deepEqual([h.maxRiderWeightKg, h.minRiderAge, h.maxSessionsPerDay, h.maxSessionsPerWeek], [60, 10, 3, null], 'lightest rider, oldest youngest rider, fewest sessions');
    // The horse's own limit wins, even over the strictest.
    await patch(`/horses/${id}`, k.m.token, { maxRiderWeightKg: 70 });
    h = await read();
    assert.deepEqual([h.maxRiderWeightKg, h.minRiderAge], [70, 10]);
    await patch(`/horses/${id}`, k.m.token, { maxRiderWeightKg: null });
    assert.equal((await read()).maxRiderWeightKg, 60, 'clearing its own limit takes the levels’ again');
    // A later change to a level reaches the horse.
    await put('beginner', { riderLevels: ['beginner'], maxRiderWeightKg: 50, minRiderAge: 6, maxSessionsPerDay: 3 });
    assert.equal((await read()).maxRiderWeightKg, 50);
    // A level that is not set up carries only its own riders and adds no limit.
    const other = await horse(k, { levels: ['intermediate', 'advanced'] });
    h = (await get(`/horses/${other}`, k.m.token)).body;
    assert.deepEqual([h.suitableLevels, h.maxRiderWeightKg, h.minRiderAge], [['intermediate', 'advanced'], 80, 10]);
    const plain = await horse(k, { levels: ['advanced'] });
    h = (await get(`/horses/${plain}`, k.m.token)).body;
    assert.deepEqual([h.suitableLevels, h.maxRiderWeightKg, h.minRiderAge, h.maxSessionsPerDay], [['advanced'], null, null, null]);
  });

  test('a horse is matched to an arena by its own levels', async () => {
    const k = await club();
    await ctx.admin.query(`UPDATE arenas SET supported_levels = '{advanced}' WHERE id = $1`, [k.arenaId]);
    const klass = await makeClass({ branchId: k.branch, startsAt: k.day + 9 * HOUR, arenaId: k.arenaId, coachId: k.coachId });
    const both = await horse(k, { levels: ['beginner', 'advanced'] });
    const low = await horse(k, { levels: ['beginner', 'intermediate'] });
    assert.equal((await give(klass, k.m.token, both)).status, 201, 'shares the advanced level');
    const refused = await give(klass, k.m.token, low);
    assert.equal(refused.status, 422);
    assert.ok(codes(refused).includes('ARENA_UNSUITABLE'));
  });
});

describe('a horse approved for some ride types', () => {
  test('is given only rides of those types, and a manager cannot go past that; a class is not limited', async () => {
    const k = await club();
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    const onlyBeach = await horse(k, { rideTypeIds: [beach] });
    const onlyDesert = await horse(k, { rideTypeIds: [desert] });
    const either = await horse(k, { rideTypeIds: [beach, desert] });
    const anyRide = await horse(k);
    const r = await ride(k, beach, 9);
    assert.equal((await give(r, k.m.token, onlyBeach)).status, 201);
    assert.equal((await give(r, k.m.token, either)).status, 201);
    assert.equal((await give(r, k.m.token, anyRide)).status, 201, 'no ride types listed: any ride');
    const refused = await give(r, k.m.token, onlyDesert);
    assert.equal(refused.status, 422, refused.text);
    assert.ok(codes(refused).includes('RIDE_TYPE_UNSUITABLE'), codes(refused).join());
    assert.match(refused.body.problems.find((p: Json) => p.code === 'RIDE_TYPE_UNSUITABLE').message, /not approved for this type of ride/);
    const forced = await give(r, k.m.token, onlyDesert, { override: { reason: 'Short of horses' } });
    assert.equal(forced.status, 422, 'a safety rule, so not even a manager can override it');
    assert.ok(forced.body.problems.some((p: Json) => p.code === 'RIDE_TYPE_UNSUITABLE' && p.notOverridable === true));
    // A class has no ride type, so a beach or desert horse is not limited there.
    const klass = await makeClass({ branchId: k.branch, startsAt: k.day + 14 * HOUR, arenaId: k.arenaId, coachId: k.coachId });
    assert.equal((await give(klass, k.m.token, onlyDesert)).status, 201);
  });

  test('the suggestions explain it, and approved horses are listed first', async () => {
    const k = await club();
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    const good = await horse(k, { name: 'Zed good', rideTypeIds: [beach] });
    const any = await horse(k, { name: 'Zed any' });
    const bad = await horse(k, { name: 'Aaa bad', rideTypeIds: [desert] });
    const r = await ride(k, beach, 10);
    const res = await get(`/schedule/${r}/horses/suggestions`, k.m.token);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.suitable.map((h: Json) => h.id).sort(), [good, any].sort());
    const no = res.body.unsuitable.find((h: Json) => h.id === bad);
    assert.ok(no.problems.some((p: Json) => p.code === 'RIDE_TYPE_UNSUITABLE'));
  });

  test('is set on the horse, shows by name, can be cleared, and must belong to the horse’s own branch', async () => {
    const k = await club();
    const other = await club();
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    const foreign = await rideType(other.branch, 'Beach ride');
    const id = await horse(k);
    assert.deepEqual((await get(`/horses/${id}`, k.m.token)).body.rideTypes, [], 'none listed means any ride');
    const set = await patch(`/horses/${id}`, k.m.token, { rideTypeIds: [desert, beach] });
    assert.equal(set.status, 200, set.text);
    const names = (await ctx.admin.query(`SELECT id, name FROM ride_types WHERE id = ANY($1)`, [[beach, desert]])).rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    assert.deepEqual(set.body.rideTypes, names.map((t) => ({ id: t.id, name: t.name })), 'listed by name');
    assert.deepEqual((await get('/horses?limit=50', k.m.token)).body.horses.find((h: Json) => h.id === id).rideTypes.length, 2);
    for (const rideTypeIds of [[foreign], [beach, beach], ['x'], 'beach']) {
      const res = await patch(`/horses/${id}`, k.m.token, { rideTypeIds });
      assert.equal(res.status, 400, JSON.stringify(rideTypeIds));
    }
    assert.equal((await patch(`/horses/${id}`, k.m.token, { rideTypeIds: [foreign] })).body.problems?.[0]?.field, 'rideTypeIds');
    assert.equal((await get(`/horses/${id}`, k.m.token)).body.rideTypes.length, 2, 'a refused change leaves the list as it was');
    assert.equal((await patch(`/horses/${id}`, k.m.token, { notes: 'x' })).body.rideTypes.length, 2, 'changing something else leaves it alone');
    assert.equal((await post('/horses', k.m.token, { branchId: k.branch, name: uniq('New'), levels: ['beginner'], rideTypeIds: [beach] })).status, 201);
    assert.equal((await post('/horses', k.m.token, { branchId: k.branch, name: uniq('New'), levels: ['beginner'], rideTypeIds: [foreign] })).status, 400);
    const cleared = await patch(`/horses/${id}`, k.m.token, { rideTypeIds: [] });
    assert.deepEqual(cleared.body.rideTypes, []);
    const hand = await staff('stable_hand', [k.branch]);
    assert.equal((await patch(`/horses/${id}`, hand.token, { rideTypeIds: [beach] })).status, 403, 'only managers change a horse');
  });

  test('replacing a horse automatically never picks one that is not approved for the ride', async () => {
    const k = await club();
    const beach = await rideType(k.branch, 'Beach ride');
    const desert = await rideType(k.branch, 'Desert ride');
    const old = await horse(k);
    const r = await ride(k, beach, 11);
    assert.equal((await give(r, k.m.token, old)).status, 201);
    const wrong = await horse(k, { rideTypeIds: [desert] });
    await ctx.admin.query(`UPDATE horses SET status = 'deceased' WHERE id = $1`, [old]);
    const none = await post(`/horses/${old}/replace-all`, k.m.token, { auto: true });
    assert.equal(none.status, 201, none.text);
    assert.equal(none.body.replaced.length, 0, 'the only other horse is a desert horse');
    assert.match(none.body.skipped[0].reason, /No other fit horse/);
    const right = await horse(k, { rideTypeIds: [beach] });
    const done = await post(`/horses/${old}/replace-all`, k.m.token, { auto: true });
    assert.equal(done.body.replaced.length, 1);
    assert.equal(done.body.replaced[0].horseId, right);
    const now = (await ctx.admin.query(`SELECT horse_id FROM horse_assignments WHERE occurrence_id = $1`, [r])).rows.map((x) => x.horse_id);
    assert.deepEqual(now, [right]);
    assert.ok(!now.includes(wrong));
  });
});
