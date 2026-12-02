// The calendar makes rides only. The automatic creation of sessions takes ride types, and so does the ride made on the spot for a rider
// (the weekly plan). A class is not something either of them makes. There is no catalogue of class types.
// Every test here runs in a branch of its own, with its own horses.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ctx, makeAccount, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { codes, HOUR } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;
/** A moment on the branch's clock (Dubai, UTC+4) on a given day (UTC midnight). */
const local = (day: number, hour: number) => new Date(day + (hour - 4) * HOUR).toISOString();
const ymd = (day: number) => new Date(day).toISOString().slice(0, 10);

/** A Dubai branch with a manager, a coach, three horses and an arena open 08:00 to 11:00. */
async function club(o: { horses?: number } = {}) {
  const branch = await makeBranch();
  await ctx.admin.query(`UPDATE branches SET time_zone = 'Asia/Dubai' WHERE id = $1`, [branch]);
  const m = await staff('manager', [branch]);
  const coachId = (await makeAccount({ role: 'coach', branchIds: [branch] })).id;
  const arena = await post('/arenas', m.token, { branchId: branch, name: uniq('Arena'), maxCapacity: 6, coachIds: [coachId], hours: [{ from: '08:00', to: '11:00' }] });
  assert.equal(arena.status, 201, arena.text);
  for (let i = 0; i < (o.horses ?? 3); i++) assert.equal((await post('/horses', m.token, { branchId: branch, name: uniq('Horse'), levels: ['beginner', 'intermediate', 'advanced'] })).status, 201);
  return { branch, m, coachId, arenaId: arena.body.id as string, day: randomDay() };
}
type Club = Awaited<ReturnType<typeof club>>;
const generate = (k: Club, body: Json) => post('/schedule/generate', k.m.token, { branchId: k.branch, arenaId: k.arenaId, from: ymd(k.day), to: ymd(k.day), ...body });
const onTheSpot = (k: Club, body: Json) => post('/schedule/session', k.m.token, { branchId: k.branch, arenaId: k.arenaId, startsAt: local(k.day, 9), ...body });
const stored = async (branch: string) =>
  (await ctx.admin.query(`SELECT title, format::text AS format, price_minor AS price, capacity, status::text AS status,
                                 (SELECT count(*)::int FROM horse_assignments h WHERE h.occurrence_id = o.id) AS horses
                            FROM occurrences o WHERE o.branch_id = $1 ORDER BY lower(o.during)`, [branch])).rows;
const rideType = async (branch: string, name: string): Promise<string> =>
  (await ctx.admin.query(`INSERT INTO ride_types (branch_id, name, price_minor, duration_minutes, min_level, any_arena) VALUES ($1,$2,11500,60,'beginner',true) RETURNING id`, [branch, uniq(name)])).rows[0].id;

describe('the calendar makes rides only', () => {
  test('a ride type fills the day', async () => {
    const k = await club();
    const type = await rideType(k.branch, 'Beach ride');
    const dry = await generate(k, { rideTypeIds: [type], dryRun: true });
    assert.equal(dry.status, 201, dry.text);
    assert.ok([...dry.body.created, ...dry.body.skipped].length > 0);
    const made = await generate(k, { rideTypeIds: [type] });
    assert.equal(made.status, 201, made.text);
    const rows = await stored(k.branch);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.format === 'ride'), 'only rides were made');
  });

  test('a class, the old list of sessions, or anything that is not a ride type is refused before anything is made', async () => {
    const k = await club();
    const other = await club();
    const foreign = await rideType(other.branch, 'Elsewhere');
    const group = { kind: 'class', format: 'group', level: 'beginner', minutes: 60, capacity: 2, priceMinor: 13000 };
    const bad: [string, Json][] = [
      ['a class in place of a ride type', { rideTypeIds: [group] }],
      ['the old list of sessions', { sessions: [group] }],
      ['the old list with a ride', { sessions: [{ kind: 'ride', typeId: await rideType(k.branch, 'Old way') }] }],
      ['nothing to make', { rideTypeIds: [] }],
      ['not a list', { rideTypeIds: 'abc' }],
      ['not an id', { rideTypeIds: ['x'] }],
      ['no ride types at all', {}],
      ['a ride type of another branch', { rideTypeIds: [foreign] }],
    ];
    for (const [what, body] of bad) {
      const res = await generate(k, body);
      assert.equal(res.status, 400, `${what}: ${res.status} ${res.text.slice(0, 200)}`);
    }
    assert.equal((await stored(k.branch)).length, 0, 'nothing was made by any of them');
  });
});

describe('a ride made on the spot', () => {
  test('one ride at a customer’s chosen time: from its ride type, with a horse, published', async () => {
    const k = await club();
    const type = await rideType(k.branch, 'Beach ride');
    const res = await onTheSpot(k, { rideTypeId: type });
    assert.equal(res.status, 201, res.text);
    const rows = await stored(k.branch);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.format, rows[0]!.status, rows[0]!.capacity, rows[0]!.price, rows[0]!.horses], ['ride', 'published', 6, 11500, 1], 'the arena’s 6 places, the ride type’s price, one horse to begin with');
  });

  test('a time outside the arena’s hours, a ride type that is not there, and a class are all refused', async () => {
    const k = await club();
    const other = await club();
    const type = await rideType(k.branch, 'Beach ride');
    const late = await onTheSpot(k, { rideTypeId: type, startsAt: local(k.day, 15) });
    assert.equal(late.status, 422, late.text);
    assert.ok(codes(late).includes('OUTSIDE_ARENA_HOURS'));
    const bad: [string, Json][] = [
      ['a ride type of another branch', { rideTypeId: await rideType(other.branch, 'Elsewhere') }],
      ['an unknown ride type', { rideTypeId: '00000000-0000-0000-0000-00000000dead' }],
      ['not an id', { rideTypeId: 'x' }],
      ['no ride type', {}],
      ['a class', { session: { kind: 'class', format: 'group', level: 'beginner', minutes: 60, capacity: 2, priceMinor: 100 } }],
    ];
    for (const [what, body] of bad) {
      const res = await onTheSpot(k, body);
      assert.equal(res.status, 400, `${what}: ${res.status} ${res.text.slice(0, 200)}`);
    }
    assert.equal((await stored(k.branch)).length, 0, 'nothing was made');
  });
});

describe('what is gone', () => {
  test('there is no class catalogue any more', async () => {
    const k = await club();
    for (const [method, path] of [['GET', '/class-types'], ['POST', '/class-types'], ['PATCH', '/class-types/00000000-0000-0000-0000-000000000101']] as const) {
      assert.equal((await api(method, path, { token: k.m.token, body: {} })).status, 404, `${method} ${path}`);
    }
    assert.equal((await get('/ride-types', k.m.token)).status, 200, 'ride types are untouched');
    assert.equal((await ctx.admin.query(`SELECT to_regclass('class_types') AS t`)).rows[0].t, null);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'occurrences' AND column_name = 'class_type_id'`)).rows[0].n, 0);
  });
});
