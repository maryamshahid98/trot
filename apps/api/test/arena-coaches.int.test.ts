// An arena can have several coaches. A ride in that arena is led by one of them; an arena with none can be led by any coach.
// The automatic creation of rides takes turns among the arena's coaches, and passes over one who is busy. Each test has a branch of its own.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ctx, makeAccount, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import type { Json } from './helpers.ts';
import { codes, HOUR, makeClass } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;
const ymd = (day: number) => new Date(day).toISOString().slice(0, 10);
/** 08:00 on the branch's clock (Dubai, UTC+4) is 04:00 UTC. */
const at8 = (day: number) => day + 4 * HOUR;

/** A Dubai branch with a manager, three coaches, six horses and a ride type. */
async function club(o: { to?: string } = {}) {
  const branch = await makeBranch();
  await ctx.admin.query(`UPDATE branches SET time_zone = 'Asia/Dubai' WHERE id = $1`, [branch]);
  const m = await staff('manager', [branch]);
  const coaches: string[] = [];
  for (let i = 0; i < 3; i++) coaches.push((await makeAccount({ role: 'coach', branchIds: [branch] })).id);
  coaches.sort();
  for (let i = 0; i < 6; i++) assert.equal((await post('/horses', m.token, { branchId: branch, name: uniq('Horse'), levels: ['beginner', 'intermediate', 'advanced'] })).status, 201);
  const ride = (await ctx.admin.query(`INSERT INTO ride_types (branch_id, name, price_minor, duration_minutes, min_level, any_arena) VALUES ($1,$2,11500,60,'beginner',true) RETURNING id`, [branch, uniq('Beach ride')])).rows[0].id as string;
  const arena = async (coachIds: string[] | undefined, extra: Json = {}) => {
    const res = await post('/arenas', m.token, { branchId: branch, name: uniq('Arena'), maxCapacity: 6, hours: [{ from: '08:00', to: o.to ?? '11:00' }], ...(coachIds ? { coachIds } : {}), ...extra });
    assert.equal(res.status, 201, res.text);
    return res.body.id as string;
  };
  return { branch, m, coaches, ride, arena, day: randomDay() };
}
type Club = Awaited<ReturnType<typeof club>>;
const generate = (k: Club, arenaId: string, body: Json = {}) => post('/schedule/generate', k.m.token, { branchId: k.branch, arenaId, from: ymd(k.day), to: ymd(k.day), rideTypeIds: [k.ride], ...body });
const coachesOfRides = async (branch: string) => (await ctx.admin.query(`SELECT coach_id FROM occurrences WHERE branch_id = $1 AND format = 'ride' ORDER BY lower(during)`, [branch])).rows.map((r) => r.coach_id as string);
const listed = async (k: Club, id: string) => (await api('GET', `/arenas?branchId=${k.branch}`, { token: k.m.token })).body.arenas.find((a: Json) => a.id === id);

describe('an arena with several coaches', () => {
  test('keeps them, listed by name; they can be replaced or cleared; changing something else leaves them alone', async () => {
    const k = await club();
    const id = await k.arena([k.coaches[0]!, k.coaches[1]!]);
    assert.deepEqual((await listed(k, id)).coaches.map((c: Json) => c.id).sort(), [k.coaches[0], k.coaches[1]]);
    assert.ok((await listed(k, id)).coaches.every((c: Json) => typeof c.name === 'string' && c.name.length > 0));
    const patch = (body: Json) => api('PATCH', `/arenas/${id}`, { token: k.m.token, body });
    assert.equal((await patch({ coachIds: [k.coaches[2]!] })).status, 200);
    assert.deepEqual((await listed(k, id)).coaches.map((c: Json) => c.id), [k.coaches[2]]);
    assert.equal((await patch({ surface: 'sand' })).status, 200);
    assert.deepEqual((await listed(k, id)).coaches.map((c: Json) => c.id), [k.coaches[2]], 'changing something else leaves the coaches alone');
    assert.equal((await patch({ coachIds: [] })).status, 200);
    assert.deepEqual((await listed(k, id)).coaches, []);
    assert.deepEqual((await listed(k, await k.arena(undefined))).coaches, [], 'none to begin with');
  });

  test('they must be coaches of the arena’s branch, each once', async () => {
    const k = await club();
    const other = await club();
    const reception = await staff('reception', [k.branch]);
    const bad: [string, unknown][] = [
      ['a coach of another branch', [other.coaches[0]]],
      ['a staff member who is not a coach', [reception.id]],
      ['the same coach twice', [k.coaches[0], k.coaches[0]]],
      ['not an id', ['x']],
      ['not a list', k.coaches[0]],
      ['an id that does not exist', ['00000000-0000-0000-0000-00000000dead']],
      ['too many', Array.from({ length: 21 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`)],
      ['the old single coach field as a list', { coachId: k.coaches[0] }],
    ];
    for (const [what, coachIds] of bad) {
      const res = await post('/arenas', k.m.token, { branchId: k.branch, name: uniq('Bad'), maxCapacity: 4, ...(what.startsWith('the old') ? coachIds as Json : { coachIds }) });
      if (what.startsWith('the old')) assert.equal(res.status, 201, 'an unknown field is ignored, so no coach is set');
      else assert.equal(res.status, 400, `${what}: ${res.status} ${res.text.slice(0, 160)}`);
    }
    const id = await k.arena([k.coaches[0]!]);
    assert.equal((await api('PATCH', `/arenas/${id}`, { token: k.m.token, body: { coachIds: [other.coaches[0]] } })).status, 400);
    assert.deepEqual((await listed(k, id)).coaches.map((c: Json) => c.id), [k.coaches[0]], 'a refused change leaves the coaches as they were');
  });

  test('a ride there is led by one of its coaches; any other is refused with the names', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[0]!, k.coaches[1]!]);
    const ride = (coachId: string, hour: number) => post('/rides', k.m.token, { rideTypeId: k.ride, arenaId, coachId, startsAt: new Date(k.day + (hour - 4) * HOUR).toISOString(), status: 'draft' });
    assert.equal((await ride(k.coaches[0]!, 8)).status, 201);
    assert.equal((await ride(k.coaches[1]!, 9)).status, 201);
    const refused = await ride(k.coaches[2]!, 10);
    assert.equal(refused.status, 422, refused.text);
    assert.ok(codes(refused).includes('ARENA_COACH'));
    assert.match(JSON.stringify(refused.body), /The coaches for this arena are/);
    const solo = await k.arena([k.coaches[0]!]);
    const soloRefused = await post('/rides', k.m.token, { rideTypeId: k.ride, arenaId: solo, coachId: k.coaches[2], startsAt: new Date(k.day + 6 * HOUR).toISOString(), status: 'draft' });
    assert.match(JSON.stringify(soloRefused.body), /is the coach for this arena/);
    const open = await k.arena(undefined);
    assert.equal((await post('/rides', k.m.token, { rideTypeId: k.ride, arenaId: open, coachId: k.coaches[2], startsAt: new Date(k.day + 6 * HOUR).toISOString(), status: 'draft' })).status, 201, 'an arena with no coaches takes any coach');
  });
});

describe('automatic rides and the coaches', () => {
  test('take turns among the arena’s coaches', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[0]!, k.coaches[1]!]);
    const res = await generate(k, arenaId);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created.length, 3);
    const led = await coachesOfRides(k.branch);
    assert.deepEqual(led, [k.coaches[0], k.coaches[1], k.coaches[0]], 'the first coach, the second, the first again');
  });

  test('a coach who is busy at that time is passed over for the next one', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[0]!, k.coaches[1]!]);
    await makeClass({ branchId: k.branch, startsAt: at8(k.day), coachId: k.coaches[0]! }); // the first coach already has a session at 08:00
    const res = await generate(k, arenaId);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created.length, 3);
    const led = await coachesOfRides(k.branch);
    assert.equal(led[0], k.coaches[1], 'the 08:00 ride goes to the coach who is free');
    assert.equal(led[1], k.coaches[1], 'the 09:00 ride is that coach’s turn');
  });

  test('when no coach is free the ride is left out with the coach’s reason, and the others are still made', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[0]!]);
    await makeClass({ branchId: k.branch, startsAt: at8(k.day), coachId: k.coaches[0]! });
    const res = await generate(k, arenaId);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created.length, 2);
    assert.equal(res.body.skipped.length, 1);
    assert.match(res.body.skipped[0].reason, /coach already has/i);
  });

  test('an arena with no coaches takes the coaches named in the request, in turn; without any it asks for them', async () => {
    const k = await club();
    const arenaId = await k.arena(undefined);
    const none = await generate(k, arenaId);
    assert.equal(none.status, 400, none.text);
    assert.equal(none.body.problems?.[0]?.field, 'coachIds');
    const res = await generate(k, arenaId, { coachIds: [k.coaches[0], k.coaches[2]] });
    assert.equal(res.status, 201, res.text);
    assert.deepEqual(await coachesOfRides(k.branch), [k.coaches[0], k.coaches[2], k.coaches[0]]);
    const arena2 = await k.arena(undefined);
    const ignored = await generate(k, arena2, { coachIds: [k.coaches[1]], dryRun: true, from: ymd(k.day + 24 * HOUR), to: ymd(k.day + 24 * HOUR) });
    assert.equal(ignored.status, 201, ignored.text);
  });

  test('an arena’s own coaches win over the ones in the request', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[1]!]);
    const res = await generate(k, arenaId, { coachIds: [k.coaches[0]] });
    assert.equal(res.status, 201, res.text);
    assert.ok((await coachesOfRides(k.branch)).every((c) => c === k.coaches[1]));
  });

  test('one ride on the spot is led by a free coach of the arena, or by the coach named when it has none', async () => {
    const k = await club();
    const arenaId = await k.arena([k.coaches[0]!, k.coaches[1]!]);
    await makeClass({ branchId: k.branch, startsAt: at8(k.day), coachId: k.coaches[0]! });
    const spot = (aId: string, body: Json = {}) => post('/schedule/session', k.m.token, { branchId: k.branch, arenaId: aId, rideTypeId: k.ride, startsAt: new Date(at8(k.day)).toISOString(), ...body });
    assert.equal((await spot(arenaId)).status, 201);
    assert.deepEqual(await coachesOfRides(k.branch), [k.coaches[1]], 'the first coach was busy, so the second leads it');
    const open = await k.arena(undefined);
    const noCoach = await spot(open);
    assert.equal(noCoach.status, 400, noCoach.text);
    assert.equal((await spot(open, { coachId: k.coaches[2] })).status, 201);
  });
});
