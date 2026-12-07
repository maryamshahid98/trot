import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeArena, makeBranch, randomDay, startApp, stopApp, tokenFor, makeAccount } from './helpers.ts';
import { codes, DAY, HOUR, makeClass, readyRider } from './booking-helpers.ts';
import { auditActions, directBooking, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
const patch = (path: string, token: string | undefined, body: unknown) => api('PATCH', path, { token, body });
const del = (path: string, token?: string) => api('DELETE', path, { token });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;

/** A horse written straight to the database, approved for the given arenas. */
async function makeHorse(o: { branchId?: string; status?: string; levels?: string[]; name?: string } = {}): Promise<string> {
  const id: string = (
    await ctx.admin.query(`INSERT INTO horses (branch_id, name, status, levels, suitable_levels) VALUES ($1,$2,$3,$4::level[],$4::level[]) RETURNING id`, [
      o.branchId ?? BRANCH, o.name ?? uniq('Horse'), o.status ?? 'available', o.levels ?? ['beginner', 'intermediate', 'advanced'],
    ])
  ).rows[0].id;
  return id;
}
const arenaOf = async (occurrenceId: string): Promise<string> => (await ctx.admin.query(`SELECT arena_id FROM occurrences WHERE id = $1`, [occurrenceId])).rows[0].arena_id;
/** A class and a rider booked into it, so a horse can be given to that rider. */
async function classWithRider(startsAt: number, o: { level?: string; hours?: number } = {}) {
  const occurrenceId = await makeClass({ startsAt, hours: o.hours });
  const riderId = await readyRider({ level: o.level });
  await directBooking({ occurrenceId, riderId });
  return { occurrenceId, riderId, arenaId: await arenaOf(occurrenceId) };
}
async function approvedHorse(arenaId: string, o: { status?: string; levels?: string[]; name?: string } = {}) {
  // A horse suits an arena by level: unless told otherwise it has the levels the arena is approved for.
  const levels = o.levels ?? ((await ctx.admin.query(`SELECT supported_levels::text[] AS l FROM arenas WHERE id = $1`, [arenaId])).rows[0].l as string[]);
  return makeHorse({ status: o.status, levels, name: o.name });
}
const assignmentCount = async (horseId: string): Promise<number> => Number((await ctx.admin.query(`SELECT count(*)::int AS n FROM horse_assignments WHERE horse_id = $1`, [horseId])).rows[0].n);

describe('horse list, create and edit', () => {
  test('no token is refused; customers cannot see horses; only managers create or edit', async () => {
    assert.equal((await get('/horses')).status, 401);
    assert.equal((await post('/horses', undefined, {})).status, 401);
    const customerAcct = await makeAccount({ role: 'customer', branchIds: [BRANCH] });
    assert.equal((await get('/horses', await tokenFor(customerAcct))).status, 403);
    const hand = await staff('stable_hand');
    const reception = await staff('reception');
    assert.equal((await get('/horses', hand.token)).status, 200);
    assert.equal((await post('/horses', hand.token, { name: uniq('H'), suitableLevels: ['beginner'] })).status, 403);
    assert.equal((await post('/horses', reception.token, { name: uniq('H'), suitableLevels: ['beginner'] })).status, 403);
    const id = await makeHorse();
    assert.equal((await patch(`/horses/${id}`, hand.token, { notes: 'x' })).status, 403);
  });

  test('a manager creates a horse; the same name is refused whatever the capital letters', async () => {
    const manager = await staff('manager');
    const name = uniq('Sultan');
    const res = await post('/horses', manager.token, { name, suitableLevels: ['beginner', 'advanced'], notes: 'Calm' });
    assert.equal(res.status, 201);
    const got = await get(`/horses/${res.body.id}`, manager.token);
    assert.equal(got.status, 200);
    assert.equal(got.body.name, name);
    assert.deepEqual([...got.body.suitableLevels].sort(), ['advanced', 'beginner']);
    assert.equal(got.body.status, 'available');
    assert.equal((await post('/horses', manager.token, { name: name.toUpperCase(), suitableLevels: ['beginner'] })).status, 409);
    assert.deepEqual(await auditActions(res.body.id), ['horse.create']);
  });

  test('bad input is refused with 400', async () => {
    const manager = await staff('manager');
    for (const body of [
      {}, { name: '', suitableLevels: ['beginner'] }, { name: 'X', suitableLevels: [] }, { name: 'X', suitableLevels: ['wizard'] },
      { name: 'X', suitableLevels: ['beginner', 'beginner'] }, { name: 'X'.repeat(500), suitableLevels: ['beginner'] },
    ]) assert.equal((await post('/horses', manager.token, body)).status, 400, JSON.stringify(body).slice(0, 80));
  });

  test('another branch cannot see or change a horse; its list is its own', async () => {
    const id = await makeHorse({ name: uniq('Private') });
    const otherBranch = await makeBranch();
    const other = await staff('manager', [otherBranch]);
    assert.equal((await get(`/horses/${id}`, other.token)).status, 404);
    assert.equal((await patch(`/horses/${id}`, other.token, { notes: 'x' })).status, 404);
    assert.equal((await post(`/horses/${id}/status`, other.token, { status: 'resting', reason: 'x' })).status, 404);
    const mine = await get('/horses', other.token);
    assert.equal(mine.status, 200);
    assert.ok(!mine.body.horses.some((h: Json) => h.id === id));
  });

  test('list filters by status and by name, and treats % as a letter', async () => {
    const manager = await staff('manager');
    const marker = uniq('Zq');
    const a = await makeHorse({ name: `${marker} one` });
    const b = await makeHorse({ name: `${marker} two`, status: 'resting' });
    const byName = await get(`/horses?q=${encodeURIComponent(marker)}`, manager.token);
    assert.deepEqual(byName.body.horses.map((h: Json) => h.id).sort(), [a, b].sort());
    const resting = await get(`/horses?q=${encodeURIComponent(marker)}&status=resting`, manager.token);
    assert.deepEqual(resting.body.horses.map((h: Json) => h.id), [b]);
    assert.equal((await get('/horses?q=%25', manager.token)).body.horses.length, 0);
    assert.equal((await get('/horses?status=flying', manager.token)).status, 400);
  });

  test('editing changes only what is sent, and refuses an empty change', async () => {
    const manager = await staff('manager');
    const id = await makeHorse({ levels: ['beginner'] });
    assert.equal((await patch(`/horses/${id}`, manager.token, {})).status, 400);
    const res = await patch(`/horses/${id}`, manager.token, { notes: 'Sensitive to noise' });
    assert.equal(res.status, 200);
    assert.equal(res.body.notes, 'Sensitive to noise');
    assert.deepEqual(res.body.suitableLevels, ['beginner']);
    const dup = await makeHorse({ name: uniq('Taken') });
    const name = (await ctx.admin.query(`SELECT name FROM horses WHERE id = $1`, [dup])).rows[0].name;
    assert.equal((await patch(`/horses/${id}`, manager.token, { name })).status, 409);
  });
});

describe('horse status', () => {
  test('the stable hand sets a status with a reason; the same status twice is refused; a reason is needed', async () => {
    const hand = await staff('stable_hand');
    const id = await makeHorse();
    assert.equal((await post(`/horses/${id}/status`, hand.token, { status: 'injured' })).status, 400);
    const ok = await post(`/horses/${id}/status`, hand.token, { status: 'injured', reason: 'Lame in the near fore' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.status, 'injured');
    assert.equal((await post(`/horses/${id}/status`, hand.token, { status: 'injured', reason: 'again' })).status, 409);
    assert.equal((await post(`/horses/${id}/status`, hand.token, { status: 'available' })).status, 201);
    assert.equal((await post(`/horses/${id}/status`, hand.token, { status: 'flying', reason: 'x' })).status, 400);
    assert.deepEqual(await auditActions(id), ['horse.status', 'horse.status']);
  });

  test('coaches and reception cannot change status; only managers retire, and a retired horse is final', async () => {
    const id = await makeHorse();
    for (const role of ['coach', 'reception']) assert.equal((await post(`/horses/${id}/status`, (await staff(role)).token, { status: 'resting', reason: 'x' })).status, 403);
    assert.equal((await post(`/horses/${id}/status`, (await staff('stable_hand')).token, { status: 'retired', reason: 'old' })).status, 403);
    const manager = await staff('manager');
    assert.equal((await post(`/horses/${id}/status`, manager.token, { status: 'retired', reason: 'Retired after 20 years' })).status, 201);
    const again = await post(`/horses/${id}/status`, manager.token, { status: 'available' });
    assert.equal(again.status, 409);
    assert.ok(codes(again).includes('HORSE_RETIRED'));
    assert.equal((await patch(`/horses/${id}`, manager.token, { notes: 'x' })).status, 409);
  });

  test('making a horse unfit lists the classes it was planned for, and does not remove them', async () => {
    const hand = await staff('stable_hand');
    const manager = await staff('manager');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, manager.token, { horseId: horse, riderId })).status, 201);
    const res = await post(`/horses/${horse}/status`, hand.token, { status: 'medical_hold', reason: 'Vet check' });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.affectedClasses.map((c: Json) => c.occurrenceId), [occurrenceId]);
    assert.equal(await assignmentCount(horse), 1);
    const back = await post(`/horses/${horse}/status`, hand.token, { status: 'available' });
    assert.deepEqual(back.body.affectedClasses, []);
  });
});

describe('workload view', () => {
  test('shows a horse sessions per day; bad ranges are refused', async () => {
    const manager = await staff('manager');
    const day = randomDay();
    const first = await classWithRider(day + 8 * HOUR);
    const horse = await approvedHorse(first.arenaId);
    const second = await classWithRider(day + 11 * HOUR);
    for (const c of [first, second]) assert.equal((await post(`/schedule/${c.occurrenceId}/horses`, manager.token, { horseId: horse, riderId: c.riderId })).status, 201);
    const iso = (ms: number) => encodeURIComponent(new Date(ms).toISOString());
    const res = await get(`/horses/${horse}/workload?from=${iso(day)}&to=${iso(day + DAY)}`, manager.token);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 2);
    assert.deepEqual(Object.values(res.body.perDay), [2]);
    assert.equal((await get(`/horses/${horse}/workload?from=${iso(day + DAY)}&to=${iso(day)}`, manager.token)).status, 400);
    assert.equal((await get(`/horses/${horse}/workload?from=${iso(day)}&to=${iso(day + 400 * DAY)}`, manager.token)).status, 400);
    assert.equal((await get(`/horses/${horse}/workload?from=nope&to=nope`, manager.token)).status, 400);
    assert.equal((await get(`/horses/${horse}/workload?from=${iso(day)}&to=${iso(day + DAY)}`, (await staff('manager', [await makeBranch()])).token)).status, 404);
  });
});

describe('giving a horse to a class', () => {
  test('no token and customers cannot plan; a coach sees only their own class', async () => {
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, undefined, { horseId: horse, riderId })).status, 401);
    const customerAcct = await makeAccount({ role: 'customer', branchIds: [BRANCH] });
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, await tokenFor(customerAcct), { horseId: horse, riderId })).status, 403);
    const strangerCoach = await staff('coach');
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, strangerCoach.token, { horseId: horse, riderId })).status, 404);
    const ownerCoachId = (await ctx.admin.query(`SELECT coach_id FROM occurrences WHERE id = $1`, [occurrenceId])).rows[0].coach_id;
    const ownerCoachAcct = (await ctx.admin.query(`SELECT email FROM accounts WHERE id = $1`, [ownerCoachId])).rows[0];
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, await tokenFor(ownerCoachAcct), { horseId: horse, riderId })).status, 201);
  });

  test('another branch cannot plan this class', async () => {
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    const other = await staff('manager', [await makeBranch()]);
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, other.token, { horseId: horse, riderId })).status, 404);
    assert.equal((await get(`/schedule/${occurrenceId}/horses`, other.token)).status, 404);
  });

  test('a suitable horse is assigned, listed, audited and can be removed', async () => {
    const reception = await staff('reception');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    const res = await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: horse, riderId });
    assert.equal(res.status, 201);
    assert.equal(res.body.overridden, false);
    const list = await get(`/schedule/${occurrenceId}/horses`, reception.token);
    assert.deepEqual(list.body.assignments.map((a: Json) => [a.horseId, a.riderId]), [[horse, riderId]]);
    assert.deepEqual(await auditActions(res.body.id), ['horse.assign']);
    const gone = await del(`/schedule/${occurrenceId}/horses/${res.body.id}`, reception.token);
    assert.equal(gone.status, 200);
    assert.equal(await assignmentCount(horse), 0);
    assert.equal((await del(`/schedule/${occurrenceId}/horses/${res.body.id}`, reception.token)).status, 404);
    assert.deepEqual(await auditActions(res.body.id), ['horse.assign', 'horse.unassign']);
  });

  test('bad input and unknown things are refused', async () => {
    const reception = await staff('reception');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    const path = `/schedule/${occurrenceId}/horses`;
    assert.equal((await post(path, reception.token, {})).status, 400);
    assert.equal((await post(path, reception.token, { horseId: 'nope' })).status, 400);
    assert.equal((await post(path, reception.token, { horseId: horse, override: { reason: '' } })).status, 400);
    assert.equal((await post('/schedule/not-an-id/horses', reception.token, { horseId: horse })).status, 400);
    assert.equal((await post(`/schedule/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/horses`, reception.token, { horseId: horse })).status, 404);
    assert.equal((await post(path, reception.token, { horseId: `${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, riderId })).status, 404);
  });

  test('the rider must be booked into the class, and a booking that was cancelled does not count', async () => {
    const reception = await staff('reception');
    const { occurrenceId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    const stranger = await readyRider();
    const res = await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: horse, riderId: stranger });
    assert.equal(res.status, 422);
    assert.ok(codes(res).includes('RIDER_NOT_IN_CLASS'));
    const cancelled = await readyRider();
    await directBooking({ occurrenceId, riderId: cancelled, status: 'cancelled' });
    assert.ok(codes(await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: horse, riderId: cancelled })).includes('RIDER_NOT_IN_CLASS'));
  });

  test('a rider has one horse; a horse carries one rider at a time', async () => {
    const reception = await staff('reception');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const h1 = await approvedHorse(arenaId);
    const h2 = await approvedHorse(arenaId);
    const path = `/schedule/${occurrenceId}/horses`;
    assert.equal((await post(path, reception.token, { horseId: h1, riderId })).status, 201);
    const second = await post(path, reception.token, { horseId: h2, riderId });
    assert.equal(second.status, 409);
    assert.ok(codes(second).includes('RIDER_HAS_HORSE'));
    const other = await readyRider();
    await directBooking({ occurrenceId, riderId: other });
    const busy = await post(path, reception.token, { horseId: h1, riderId: other });
    assert.equal(busy.status, 409);
    assert.ok(codes(busy).includes('HORSE_BUSY'));
  });

  test('two people giving the same horse at the same moment: exactly one wins', async () => {
    const reception = await staff('reception');
    const a = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(a.arenaId);
    const b = await classWithRider(Date.parse(new Date(randomDay() + 8 * HOUR).toISOString()));
    // Move class b onto exactly the same hours as class a.
    await ctx.admin.query(`UPDATE occurrences SET during = (SELECT during FROM occurrences WHERE id = $1) WHERE id = $2`, [a.occurrenceId, b.occurrenceId]);
    const results = await Promise.all([
      post(`/schedule/${a.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: a.riderId }),
      post(`/schedule/${b.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: b.riderId }),
    ]);
    // The horse row is locked, so the second request waits, then sees the first and is refused by the rules (422); the database exclusion is only the backstop (409).
    const statuses = results.map((r) => r.status).sort();
    assert.equal(statuses[0], 201);
    assert.ok([409, 422].includes(statuses[1]), `second request got ${statuses[1]}`);
    assert.equal(await assignmentCount(horse), 1);
  });

  test('safety rules: unavailable horse, a horse with no level in common with the arena, wrong level are refused and cannot be overridden', async () => {
    const manager = await staff('manager');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR, { level: 'beginner' });
    const path = `/schedule/${occurrenceId}/horses`;
    const injured = await approvedHorse(arenaId, { status: 'injured' });
    // The arena is only for advanced riders: a horse that has no advanced level does not suit it.
    await ctx.admin.query(`UPDATE arenas SET supported_levels = '{advanced}' WHERE id = $1`, [arenaId]);
    const wrongArena = await makeHorse({ levels: ['beginner'] });
    const wrongLevel = await approvedHorse(arenaId, { levels: ['advanced'] });
    for (const [horse, code] of [[injured, 'HORSE_UNAVAILABLE'], [wrongArena, 'ARENA_UNSUITABLE'], [wrongLevel, 'LEVEL_UNSUITABLE']] as const) {
      const plain = await post(path, manager.token, { horseId: horse, riderId });
      assert.equal(plain.status, 422);
      assert.ok(codes(plain).includes(code), code);
      const forced = await post(path, manager.token, { horseId: horse, riderId, override: { reason: 'I know best' } });
      assert.equal(forced.status, 422, `${code} must not be overridable`);
      assert.ok(forced.body.problems.every((p: Json) => p.notOverridable));
      assert.equal(await assignmentCount(horse), 0);
    }
  });

  test('rest gap, daily limit and weekly limit refuse; a manager may override them with a reason, nobody else', async () => {
    const reception = await staff('reception');
    const manager = await staff('manager');
    // Day with 3 sessions already, a 4th the same day breaks the daily limit.
    const day = randomDay();
    const first = await classWithRider(day + 5 * HOUR);
    const horse = await approvedHorse(first.arenaId);
    // There is no daily limit unless one is set, so this horse is given three.
    await ctx.admin.query(`UPDATE horses SET max_sessions_per_day = 3 WHERE id = $1`, [horse]);
    const planned = [first];
    for (const hour of [7, 9]) {
      const c = await classWithRider(day + hour * HOUR);
      planned.push(c);
    }
    for (const c of planned) assert.equal((await post(`/schedule/${c.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: c.riderId })).status, 201);
    const fourth = await classWithRider(day + 11 * HOUR);
    const refused = await post(`/schedule/${fourth.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: fourth.riderId });
    assert.equal(refused.status, 422);
    assert.ok(codes(refused).includes('HORSE_DAILY_LIMIT'));
    const noReason = await post(`/schedule/${fourth.occurrenceId}/horses`, manager.token, { horseId: horse, riderId: fourth.riderId, override: {} });
    assert.equal(noReason.status, 400);
    const byReception = await post(`/schedule/${fourth.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: fourth.riderId, override: { reason: 'busy day' } });
    assert.equal(byReception.status, 403);
    assert.equal(await assignmentCount(horse), 3);
    const forced = await post(`/schedule/${fourth.occurrenceId}/horses`, manager.token, { horseId: horse, riderId: fourth.riderId, override: { reason: 'Show preparation' } });
    assert.equal(forced.status, 201);
    assert.equal(forced.body.overridden, true);
    assert.ok(forced.body.problems.some((p: Json) => p.code === 'HORSE_DAILY_LIMIT'));
    assert.deepEqual(await auditActions(forced.body.id), ['horse.assign_override']);
    const detail = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1`, [forced.body.id])).rows[0].detail;
    assert.equal(detail.reason, 'Show preparation');
  });

  test('a class that starts less than the rest after the horse finishes breaks the rest gap', async () => {
    const reception = await staff('reception');
    const day = randomDay();
    const early = await classWithRider(day + 8 * HOUR);
    const horse = await approvedHorse(early.arenaId);
    // No rest is needed unless one is set, so this horse is given an hour.
    await ctx.admin.query(`UPDATE horses SET min_rest_minutes = 60 WHERE id = $1`, [horse]);
    assert.equal((await post(`/schedule/${early.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: early.riderId })).status, 201);
    const tight = await classWithRider(day + 9.5 * HOUR);
    const res = await post(`/schedule/${tight.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: tight.riderId });
    assert.equal(res.status, 422);
    assert.deepEqual(codes(res), ['HORSE_REST_GAP']);
    const fine = await classWithRider(day + 11 * HOUR);
    assert.equal((await post(`/schedule/${fine.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: fine.riderId })).status, 201);
  });

  test('the weekly limit refuses a 16th session in a club week', async () => {
    const reception = await staff('reception');
    const week = 7 * DAY;
    const weekStart = Math.floor((randomDay() - 2 * DAY) / week) * week + 2 * DAY;
    const horse = await makeHorse();
    // There is no weekly limit unless one is set, so this horse is given fifteen.
    await ctx.admin.query(`UPDATE horses SET max_sessions_per_week = 15 WHERE id = $1`, [horse]);
    const make = async (dayOffset: number, hour: number) => {
      const c = await classWithRider(weekStart + dayOffset * DAY + hour * HOUR);
      return c;
    };
    for (let d = 0; d < 5; d++) for (const h of [5, 7, 9]) {
      const c = await make(d, h);
      await ctx.admin.query(`INSERT INTO horse_assignments (occurrence_id, horse_id, rider_id, during) SELECT id, $2, $3, during FROM occurrences WHERE id = $1`, [c.occurrenceId, horse, c.riderId]);
    }
    const sixteenth = await make(5, 8);
    const res = await post(`/schedule/${sixteenth.occurrenceId}/horses`, reception.token, { horseId: horse, riderId: sixteenth.riderId });
    assert.equal(res.status, 422);
    assert.deepEqual(codes(res), ['HORSE_WEEKLY_LIMIT']);
  });

  test('a finished, cancelled or already started class cannot be changed', async () => {
    const reception = await staff('reception');
    for (const status of ['completed', 'cancelled']) {
      const occurrenceId = await makeClass({ startsAt: randomDay() + 8 * HOUR, status });
      const riderId = await readyRider();
      await directBooking({ occurrenceId, riderId });
      const horse = await approvedHorse(await arenaOf(occurrenceId));
      const res = await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: horse, riderId });
      assert.equal(res.status, 409, status);
      assert.ok(codes(res).includes('CLASS_CLOSED'));
    }
    const started = await makeClass({ startsAt: Date.now() - 2 * HOUR, hours: 1 });
    const riderId = await readyRider();
    await directBooking({ occurrenceId: started, riderId });
    const horse = await approvedHorse(await arenaOf(started));
    assert.ok(codes(await post(`/schedule/${started}/horses`, reception.token, { horseId: horse, riderId })).includes('CLASS_CLOSED'));
  });

  test('a horse can be given to the class without naming a rider (checked against every rider in it)', async () => {
    const reception = await staff('reception');
    const { occurrenceId, arenaId } = await classWithRider(randomDay() + 8 * HOUR, { level: 'beginner' });
    const strong = await approvedHorse(arenaId, { levels: ['advanced'] });
    assert.ok(codes(await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: strong })).includes('LEVEL_UNSUITABLE'));
    const ok = await approvedHorse(arenaId);
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, reception.token, { horseId: ok })).status, 201);
  });

  test('cancelling the class frees its horses', async () => {
    const manager = await staff('manager');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const horse = await approvedHorse(arenaId);
    assert.equal((await post(`/schedule/${occurrenceId}/horses`, manager.token, { horseId: horse, riderId })).status, 201);
    const cancelled = await post(`/schedule/${occurrenceId}/cancel`, manager.token, { reason: 'Storm' });
    assert.equal(cancelled.status, 201);
    assert.equal(await assignmentCount(horse), 0);
  });

  test('suggestions split horses into suitable and unsuitable, with reasons', async () => {
    // A branch of its own, so the horses of other tests are not in the list.
    const branch = await makeBranch();
    const reception = await staff('reception', [branch]);
    const arenaId = await makeArena(branch);
    const coachId = (await makeAccount({ role: 'coach', branchIds: [branch] })).id;
    const occurrenceId = await makeClass({ startsAt: randomDay() + 8 * HOUR, branchId: branch, arenaId, coachId });
    const riderId = await readyRider({ branchId: branch, level: 'beginner' });
    await directBooking({ occurrenceId, riderId, branchId: branch });
    const good = await makeHorse({ branchId: branch });
    const resting = await makeHorse({ branchId: branch, status: 'resting' });
    const retired = await makeHorse({ branchId: branch, status: 'retired' });
    const res = await get(`/schedule/${occurrenceId}/horses/suggestions?riderId=${riderId}`, reception.token);
    assert.equal(res.status, 200);
    assert.ok(res.body.suitable.some((h: Json) => h.id === good));
    const rest = res.body.unsuitable.find((h: Json) => h.id === resting);
    assert.ok(rest.problems.some((p: Json) => p.code === 'HORSE_UNAVAILABLE'));
    assert.ok(![...res.body.suitable, ...res.body.unsuitable].some((h) => h.id === retired));
    assert.equal(res.body.truncated, false);
    assert.equal((await get(`/schedule/${occurrenceId}/horses/suggestions?riderId=${await readyRider({ branchId: branch })}`, reception.token)).status, 422);
    assert.equal((await get(`/schedule/${occurrenceId}/horses/suggestions`, undefined)).status, 401);
    assert.equal((await get(`/schedule/${occurrenceId}/horses/suggestions`, (await staff('stable_hand', [branch])).token)).status, 200);
  });
});

describe('a horse that has died', () => {
  test('only a manager can record it, it needs a reason, and it is final', async () => {
    const id = await makeHorse();
    for (const role of ['stable_hand', 'coach', 'reception']) {
      assert.equal((await post(`/horses/${id}/status`, (await staff(role)).token, { status: 'deceased', reason: 'Colic' })).status, 403, role);
    }
    const manager = await staff('manager');
    assert.equal((await post(`/horses/${id}/status`, manager.token, { status: 'deceased' })).status, 400, 'a reason is required');
    assert.equal((await post(`/horses/${id}/status`, manager.token, { status: 'deceased', reason: 'Colic' })).status, 201);
    const again = await post(`/horses/${id}/status`, manager.token, { status: 'available' });
    assert.equal(again.status, 409);
    assert.ok(codes(again).includes('HORSE_DECEASED'));
    assert.equal((await patch(`/horses/${id}`, manager.token, { notes: 'x' })).status, 409);
    assert.deepEqual(await auditActions(id), ['horse.status']);
  });

  test('it is never offered for a session', async () => {
    const reception = await staff('reception');
    const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR);
    const gone = await approvedHorse(arenaId, { status: 'deceased' });
    const res = await get(`/schedule/${occurrenceId}/horses/suggestions?riderId=${riderId}`, reception.token);
    assert.equal(res.status, 200);
    assert.ok(![...res.body.suitable, ...res.body.unsuitable].some((h: Json) => h.id === gone));
  });
});

describe('replacing a horse on all its sessions at once', () => {
  /** Sessions in one arena, each with its own rider, with `horse` given to each rider. */
  async function sessions(horse: string, arenaId: string, starts: number[], where?: { branch: string; token: string; coachId: string }) {
    const token = where ? where.token : (await staff('manager')).token;
    const out: { occurrenceId: string; riderId: string }[] = [];
    for (const startsAt of starts) {
      const occurrenceId = await makeClass({ startsAt, arenaId, ...(where ? { branchId: where.branch, coachId: where.coachId } : {}) });
      const riderId = await readyRider(where ? { branchId: where.branch } : {});
      await directBooking({ occurrenceId, riderId, ...(where ? { branchId: where.branch } : {}) });
      assert.equal((await post(`/schedule/${occurrenceId}/horses`, token, { horseId: horse, riderId })).status, 201);
      out.push({ occurrenceId, riderId });
    }
    return out;
  }
  const setStatus = (horse: string, status: string) => ctx.admin.query(`UPDATE horses SET status = $2 WHERE id = $1`, [horse, status]);
  const arenaWithSessionsDay = async () => ({ arenaId: await makeArena(), day: randomDay() });

  test('a named horse takes every session it can; one that clashes keeps the old horse and says why; a preview changes nothing', async () => {
    const manager = await staff('manager');
    const { arenaId, day } = await arenaWithSessionsDay();
    const old = await makeHorse();
    const next = await makeHorse();
    const made = await sessions(old, arenaId, [day + 8 * HOUR, day + 11 * HOUR, day + 14 * HOUR]);
    // The replacement is already busy at the time of the middle session.
    const clash = await makeClass({ startsAt: day + 11 * HOUR });
    await ctx.admin.query(`INSERT INTO horse_assignments (occurrence_id, horse_id, during) SELECT id, $2, during FROM occurrences WHERE id = $1`, [clash, next]);
    await setStatus(old, 'injured');

    const preview = await post(`/horses/${old}/replace-all`, manager.token, { horseId: next, preview: true });
    assert.equal(preview.status, 201);
    assert.equal(preview.body.preview, true);
    assert.equal(preview.body.replaced.length, 2);
    assert.equal(preview.body.skipped.length, 1);
    assert.equal(preview.body.skipped[0].occurrenceId, made[1].occurrenceId);
    assert.ok(typeof preview.body.skipped[0].reason === 'string' && preview.body.skipped[0].reason.length > 0);
    assert.equal(await assignmentCount(old), 3, 'a preview changes nothing');
    assert.equal(await assignmentCount(next), 1);

    const done = await post(`/horses/${old}/replace-all`, manager.token, { horseId: next });
    assert.equal(done.status, 201);
    assert.equal(done.body.preview, false);
    assert.deepEqual(done.body.replaced.map((r: Json) => r.occurrenceId), [made[0].occurrenceId, made[2].occurrenceId]);
    assert.equal(await assignmentCount(old), 1, 'only the clashing session still has the old horse');
    assert.equal(await assignmentCount(next), 3);
    const kept = (await ctx.admin.query(`SELECT rider_id FROM horse_assignments WHERE horse_id = $1 AND rider_id IS NOT NULL ORDER BY lower(during)`, [next])).rows.map((r) => r.rider_id);
    assert.deepEqual(kept, [made[0].riderId, made[2].riderId], 'each rider keeps their own place on the new horse');
    assert.ok((await auditActions(done.body.replaced[0].assignmentId)).includes('horse.unassign'));
  });

  test('automatic: each session gets a fit horse, and a session nobody can take is reported, not dropped', async () => {
    // A branch of its own: any fit horse of a branch may be chosen, so the horses of other tests must not be in it.
    const branch = await makeBranch();
    const manager = await staff('manager', [branch]);
    const where = { branch, token: manager.token, coachId: (await makeAccount({ role: 'coach', branchIds: [branch] })).id };
    const day = randomDay();
    const arenaId = await makeArena(branch);
    const otherArena = await makeArena(branch);
    await ctx.admin.query(`UPDATE arenas SET supported_levels = '{advanced}' WHERE id = $1`, [otherArena]); // only for advanced riders
    const old = await makeHorse({ branchId: branch });
    const a = await makeHorse({ branchId: branch, levels: ['beginner', 'intermediate'] });
    const b = await makeHorse({ branchId: branch, levels: ['beginner', 'intermediate'] });
    const made = await sessions(old, arenaId, [day + 8 * HOUR, day + 11 * HOUR], where);
    const lonely = await sessions(old, otherArena, [day + 14 * HOUR], where); // the other horses have no advanced level, so none suits this arena
    await setStatus(old, 'deceased');

    const res = await post(`/horses/${old}/replace-all`, manager.token, { auto: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.replaced.length, 2);
    assert.ok(res.body.replaced.every((r: Json) => [a, b].includes(r.horseId)));
    assert.deepEqual(res.body.skipped.map((s: Json) => s.occurrenceId), [lonely[0].occurrenceId]);
    assert.match(res.body.skipped[0].reason, /No other fit horse/);
    assert.equal(await assignmentCount(old), 1, 'the session nobody could take is still down for the old horse');
    for (const m of made) {
      const now = (await ctx.admin.query(`SELECT horse_id FROM horse_assignments WHERE occurrence_id = $1`, [m.occurrenceId])).rows;
      assert.equal(now.length, 1);
      assert.ok([a, b].includes(now[0].horse_id));
    }
  });

  test('"until" leaves later sessions alone, for a horse that is only out for a while', async () => {
    const manager = await staff('manager');
    const { arenaId, day } = await arenaWithSessionsDay();
    const old = await makeHorse();
    const next = await makeHorse();
    const made = await sessions(old, arenaId, [day + 8 * HOUR, day + 10 * DAY + 8 * HOUR]);
    await setStatus(old, 'injured');
    const until = new Date(day + 3 * DAY).toISOString().slice(0, 10);
    const res = await post(`/horses/${old}/replace-all`, manager.token, { horseId: next, until });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.replaced.map((r: Json) => r.occurrenceId), [made[0].occurrenceId]);
    assert.equal(res.body.leftAlone, 1);
    assert.equal(await assignmentCount(old), 1);
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, { horseId: next, until: 'tomorrow' })).status, 400);
  });

  test('refused when the horse is still fit, the replacement is wrong, or the request is unclear', async () => {
    const manager = await staff('manager');
    const { arenaId, day } = await arenaWithSessionsDay();
    const old = await makeHorse();
    const next = await makeHorse();
    await sessions(old, arenaId, [day + 8 * HOUR]);
    const fit = await post(`/horses/${old}/replace-all`, manager.token, { horseId: next });
    assert.equal(fit.status, 409);
    assert.ok(codes(fit).includes('HORSE_STILL_FIT'));
    await setStatus(old, 'injured');
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, { horseId: old })).status, 422, 'a horse cannot replace itself');
    const resting = await makeHorse({ status: 'resting' });
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, { horseId: resting })).status, 422, 'the replacement must be fit');
    const elsewhere = await makeHorse({ branchId: await makeBranch() });
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, { horseId: elsewhere })).status, 404, 'a horse of another club is not even visible');
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, {})).status, 400, 'name a horse or choose automatic');
    assert.equal((await post(`/horses/${old}/replace-all`, manager.token, { horseId: next, auto: true })).status, 400, 'not both');
    assert.equal((await post(`/horses/00000000-0000-0000-0000-00000000dead/replace-all`, manager.token, { auto: true })).status, 404);
    assert.equal(await assignmentCount(old), 1, 'nothing was changed');
  });

  test('no token and customers are refused; a coach replaces only on their own classes', async () => {
    const { arenaId, day } = await arenaWithSessionsDay();
    const old = await makeHorse();
    await makeHorse();
    await sessions(old, arenaId, [day + 8 * HOUR]);
    await setStatus(old, 'injured');
    assert.equal((await post(`/horses/${old}/replace-all`, undefined, { auto: true })).status, 401);
    const customerAcct = await makeAccount({ role: 'customer', branchIds: [BRANCH] });
    assert.equal((await post(`/horses/${old}/replace-all`, await tokenFor(customerAcct), { auto: true })).status, 403);
    const stranger = await staff('coach');
    const res = await post(`/horses/${old}/replace-all`, stranger.token, { auto: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.replaced.length + res.body.skipped.length, 0, "another coach's classes are not theirs to change");
    assert.equal(await assignmentCount(old), 1);
  });
});

describe('a horse works in an arena when they share a level', () => {
  test('a beginner and intermediate horse suits a beginner, an intermediate or a mixed arena, not an advanced one', async () => {
    const manager = await staff('manager');
    const horse = await makeHorse({ levels: ['beginner', 'intermediate'] });
    const cases: [string[], boolean][] = [
      [['beginner'], true], [['intermediate'], true], [['beginner', 'intermediate'], true], [['beginner', 'intermediate', 'advanced'], true],
      [['intermediate', 'advanced'], true], [['advanced'], false],
    ];
    for (const [arenaLevels, suits] of cases) {
      const { occurrenceId, riderId, arenaId } = await classWithRider(randomDay() + 8 * HOUR, { level: 'beginner' });
      await ctx.admin.query(`UPDATE arenas SET supported_levels = $2::level[] WHERE id = $1`, [arenaId, arenaLevels]);
      const res = await post(`/schedule/${occurrenceId}/horses`, manager.token, { horseId: horse, riderId });
      if (suits) assert.equal(res.status, 201, `${arenaLevels.join('+')}: ${JSON.stringify(res.body)}`);
      else {
        assert.equal(res.status, 422, arenaLevels.join('+'));
        assert.ok(codes(res).includes('ARENA_UNSUITABLE'), arenaLevels.join('+'));
      }
    }
  });

  test('the horse record no longer carries a list of arenas, and the arena list no longer counts horses', async () => {
    const manager = await staff('manager');
    const id = await makeHorse({ name: uniq('No arena list') });
    const one = await get(`/horses/${id}`, manager.token);
    assert.equal(one.body.arenaIds, undefined);
    const arenaId = await makeArena();
    const listed = (await get('/arenas', manager.token)).body.arenas.find((a: Json) => a.id === arenaId);
    assert.equal(listed.horseCount, undefined);
  });
});
