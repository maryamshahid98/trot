// An arena can be open in several parts of the day (08:00 to 11:00, then 17:00 to 20:00), the same every day. A session must fit inside one
// slot, and the automatic creation of sessions fills each slot. Times below are on the branch's clock, which is Dubai (UTC+4, no daylight saving).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeAccount, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { codes, HOUR } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(async () => {
  await startApp();
  const tz = (await ctx.admin.query(`SELECT time_zone FROM branches WHERE id = $1`, [BRANCH])).rows[0].time_zone;
  assert.equal(tz, 'Asia/Dubai', 'these tests are written for the Dubai clock');
});
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
const patch = (path: string, token: string, body: unknown) => api('PATCH', path, { token, body });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;
/** A moment on the branch's clock (UTC+4) on a given day (UTC midnight): 9 means 09:00 in Dubai. */
const local = (day: number, hour: number, minute = 0) => new Date(day + (hour - 4) * HOUR + minute * 60_000).toISOString();
const SLOTS = [{ from: '08:00', to: '11:00' }, { from: '17:00', to: '20:00' }];

describe('an arena with several opening slots', () => {
  test('keeps its slots in order, and an empty list means no limit', async () => {
    const m = await staff('manager');
    const made = await post('/arenas', m.token, { name: uniq('Slots'), maxCapacity: 6, hours: [SLOTS[1], SLOTS[0]] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const listed = (await get('/arenas', m.token)).body.arenas.find((a: Json) => a.id === made.body.id);
    assert.deepEqual(listed.hours, SLOTS, 'listed in the order of the day');
    assert.equal(listed.opensAt, undefined, 'the single opening time is gone');
    assert.equal(listed.horseCount, undefined, 'and so is the horse count');
    const one = await patch(`/arenas/${made.body.id}`, m.token, { hours: [{ from: '06:00', to: '22:00' }] });
    assert.deepEqual(one.body.hours, [{ from: '06:00', to: '22:00' }]);
    const none = await patch(`/arenas/${made.body.id}`, m.token, { hours: [] });
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.hours, []);
    const untouched = await patch(`/arenas/${made.body.id}`, m.token, { surface: 'sand' });
    assert.deepEqual(untouched.body.hours, [], 'changing something else leaves the hours alone');
  });

  test('slots that overlap, touch, run backwards or are too many are refused', async () => {
    const m = await staff('manager');
    const bad: [string, unknown][] = [
      ['overlap', [{ from: '08:00', to: '12:00' }, { from: '11:00', to: '14:00' }]],
      ['touch', [{ from: '08:00', to: '11:00' }, { from: '11:00', to: '14:00' }]],
      ['close before opening', [{ from: '11:00', to: '08:00' }]],
      ['zero length', [{ from: '09:00', to: '09:00' }]],
      ['not a time', [{ from: '25:00', to: '26:00' }]],
      ['seven slots', Array.from({ length: 7 }, (_, i) => ({ from: `${String(6 + i * 2).padStart(2, '0')}:00`, to: `${String(7 + i * 2).padStart(2, '0')}:00` }))],
      ['not a list', { from: '08:00', to: '11:00' }],
    ];
    for (const [what, hours] of bad) {
      const res = await post('/arenas', m.token, { name: uniq('Bad'), maxCapacity: 4, hours });
      assert.equal(res.status, 400, `${what}: ${JSON.stringify(res.body)}`);
    }
    assert.equal((await post('/arenas', m.token, { name: uniq('Six'), maxCapacity: 4, hours: Array.from({ length: 6 }, (_, i) => ({ from: `${String(6 + i * 2).padStart(2, '0')}:00`, to: `${String(7 + i * 2).padStart(2, '0')}:00` })) })).status, 201, 'six is the most');
  });

  test('a session must fit inside one slot', async () => {
    const m = await staff('manager');
    const arena = (await post('/arenas', m.token, { name: uniq('Two parts'), maxCapacity: 6, hours: SLOTS })).body.id;
    const coach = (await makeAccount({ role: 'coach' })).id;
    const day = randomDay();
    const mk = (from: [number, number], to: [number, number], extra: object = {}) =>
      post('/schedule', m.token, { branchId: BRANCH, title: uniq('Lesson'), arenaId: arena, coachId: coach, format: 'group', capacity: 4, priceMinor: 100, startsAt: local(day, ...from), endsAt: local(day, ...to), ...extra });
    assert.equal((await mk([9, 0], [10, 0])).status, 201, 'inside the morning slot');
    assert.equal((await mk([17, 30], [18, 30])).status, 201, 'inside the evening slot');
    assert.equal((await mk([8, 0], [8, 30])).status, 201, 'from the very start of a slot');
    assert.equal((await mk([19, 0], [20, 0])).status, 201, 'up to the very end of a slot');
    for (const [what, from, to] of [['across the end of the morning', [10, 30], [11, 30]], ['in the break', [12, 0], [13, 0]], ['before opening', [7, 0], [8, 30]], ['across the whole break', [10, 0], [18, 0]], ['after closing', [20, 0], [21, 0]]] as [string, [number, number], [number, number]][]) {
      const res = await mk(from, to);
      assert.equal(res.status, 422, what);
      assert.ok(codes(res).includes('OUTSIDE_ARENA_HOURS'), `${what}: ${codes(res)}`);
    }
    const reception = await staff('reception');
    const refused = await post('/schedule', reception.token, { branchId: BRANCH, title: uniq('Lesson'), arenaId: arena, coachId: coach, format: 'group', capacity: 4, priceMinor: 100, startsAt: local(day, 12), endsAt: local(day, 13), override: { reason: 'x' } });
    assert.ok(refused.status === 403 || refused.status === 422, 'reception cannot override');
    assert.equal((await mk([12, 0], [13, 0], { override: { reason: 'Special event' } })).status, 201, 'a manager can, with a reason');
  });

  test('the free-places list says when the arena is open', async () => {
    const m = await staff('manager');
    const arena = (await post('/arenas', m.token, { name: uniq('Open parts'), maxCapacity: 6, hours: SLOTS })).body.id;
    const day = randomDay();
    const free = async (h: number, h2: number) => (await get(`/schedule/availability?branchId=${BRANCH}&startsAt=${encodeURIComponent(local(day, h))}&endsAt=${encodeURIComponent(local(day, h2))}`, m.token)).body.arenas.find((a: Json) => a.id === arena);
    assert.equal((await free(9, 10)).free, true);
    const gap = await free(12, 13);
    assert.equal(gap.free, false);
    assert.match(gap.reasons.join(' '), /Open 08:00 to 11:00 and 17:00 to 20:00 only\./);
  });

  test('an arena with no slots has no limit', async () => {
    const m = await staff('manager');
    const arena = (await post('/arenas', m.token, { name: uniq('Always'), maxCapacity: 6 })).body.id;
    const res = await post('/schedule', m.token, { branchId: BRANCH, title: uniq('Late'), arenaId: arena, coachId: (await makeAccount({ role: 'coach' })).id, format: 'group', capacity: 4, priceMinor: 0, startsAt: local(randomDay(), 22), endsAt: local(randomDay(), 23) });
    assert.notEqual(res.status, 500);
    assert.ok(!codes(res).includes('OUTSIDE_ARENA_HOURS'));
  });
});

describe('automatic creation of sessions fills each slot', () => {
  test('a day with two slots gets sessions in both and none in the break', async () => {
    const m = await staff('manager');
    const coach = (await makeAccount({ role: 'coach' })).id;
    const arena = (await post('/arenas', m.token, { name: uniq('Auto'), maxCapacity: 6, hours: SLOTS, coachIds: [coach] })).body.id;
    const ride = (await ctx.admin.query(`INSERT INTO ride_types (branch_id, name, price_minor, duration_minutes, min_level, any_arena) VALUES ($1,$2,5000,60,'beginner',true) RETURNING id`, [BRANCH, uniq('Hour ride')])).rows[0].id;
    const day = new Date(randomDay()).toISOString().slice(0, 10);
    const run = (body: object) => post('/schedule/generate', m.token, { branchId: BRANCH, arenaId: arena, from: day, to: day, rideTypeIds: [ride], dryRun: true, ...body });
    const res = await run({});
    assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
    const times = [...res.body.created, ...res.body.skipped].map((s: Json) => new Date(Date.parse(s.startsAt) + 4 * HOUR).toISOString().slice(11, 16)).sort();
    assert.deepEqual(times, ['08:00', '09:00', '10:00', '17:00', '18:00', '19:00'], 'one hour at a time inside each slot, nothing between 11:00 and 17:00');
    // An arena with no hours cannot be filled.
    const empty = (await post('/arenas', m.token, { name: uniq('No hours'), maxCapacity: 6, coachIds: [coach] })).body.id;
    const refused = await run({ arenaId: empty });
    assert.equal(refused.status, 422);
    assert.match(JSON.stringify(refused.body), /Set the opening hours/);
  });
});
