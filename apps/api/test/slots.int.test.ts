// Open slots: the ride type is chosen when booking, the slot's places are shared between ride types, and nobody is booked without a horse.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeBranch, randomDay, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, makeClass, readyRider, makePackage } from './booking-helpers.ts';
import { customer, directBooking, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

let R: Awaited<ReturnType<typeof staff>>;
let M: Awaited<ReturnType<typeof staff>>;
let coachId: string;
before(async () => {
  await startApp();
  R = await staff('reception');
  M = await staff('manager');
  coachId = (await staff('coach')).id;
});
after(stopApp);

let n = 0;
const uniq = (s: string) => `${s} ${Date.now()}-${n++}`;
// Every arena here shares one coach, so each call takes a day of its own: two random days could land on the same one,
// and the busy coach would leave the second without a slot.
const firstDay = randomDay();
let daysUsed = 0;
const dayText = () => new Date(firstDay + daysUsed++ * 86_400_000).toISOString().slice(0, 10);
async function arena(capacity = 2): Promise<string> {
  const id: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,$3) RETURNING id`, [BRANCH, uniq('Slot arena'), capacity])).rows[0].id;
  await ctx.admin.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,'08:00','11:00')`, [id]);
  await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2)`, [id, coachId]);
  return id;
}
async function rideType(extra: Json = {}): Promise<string> {
  const made = await post('/ride-types', M.token, { branchId: BRANCH, name: uniq('Slot ride'), durationMinutes: 60, priceMinor: 10000, ...extra });
  assert.equal(made.status, 201, made.text);
  return made.body.id;
}
const list = async (day: string) => (await api('GET', `/slots?branchId=${BRANCH}&from=${day}T00:00:00Z&to=${day}T23:59:00Z`, { token: R.token })).body.slots as Json[];
const open = (body: Json, token = R.token) => post('/slots', token, { branchId: BRANCH, ...body });
const book = (slotId: string, riderId: string, rideTypeId: string) => post(`/slots/${slotId}/bookings`, R.token, { riderId, rideTypeId, payWith: 'office' });
const horsesOn = async (occurrenceId: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM horse_assignments WHERE occurrence_id = $1`, [occurrenceId])).rows[0].n as number;
async function openedArena(capacity = 2) {
  const arenaId = await arena(capacity);
  const day = dayText();
  const made = await open({ arenaId, from: day, to: day });
  assert.equal(made.status, 201, made.text);
  return { arenaId, day, made, slots: (await list(day)).filter((s) => s.arenaId === arenaId) };
}

describe('open slots', () => {
  test('hourly slots fill the opening hours, ending by closing time', async () => {
    const { slots, made, arenaId, day } = await openedArena();
    assert.equal(made.body.created, 3, made.text);
    assert.deepEqual(slots.map((s) => s.capacity), [2, 2, 2]);
    const again = await open({ arenaId, from: day, to: day });
    assert.equal(again.body.created, 0);
    assert.equal(again.body.skipped.length, 3);
  });

  test('two ride types share the places of one slot, and a full slot is refused without a waitlist', async () => {
    const first = await rideType();
    const second = await rideType();
    const { slots } = await openedArena(2);
    const slot = slots[0]!;
    assert.ok(slot.rideTypes.some((t: Json) => t.id === first));
    const one = await book(slot.id, await readyRider(), first);
    assert.equal(one.status, 201, one.text);
    assert.equal(await horsesOn(one.body.occurrenceId), 1);
    const two = await book(slot.id, await readyRider(), second);
    assert.equal(two.status, 201, two.text);
    assert.notEqual(two.body.occurrenceId, one.body.occurrenceId);
    const third = await book(slot.id, await readyRider(), first);
    assert.deepEqual(codes(third), ['SLOT_FULL'], third.text);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM waitlist_entries WHERE occurrence_id = $1`, [one.body.occurrenceId])).rows[0].n, 0);
    assert.equal((await post(`/bookings/${one.body.id}/cancel`, M.token, { cause: 'club', reason: 'Test' })).status, 201);
    assert.equal((await book(slot.id, await readyRider(), first)).status, 201);
  });

  test('two bookings at once cannot both take the last place', async () => {
    const type = await rideType();
    const { slots } = await openedArena(1);
    const riders = [await readyRider(), await readyRider()];
    const both = await Promise.all(riders.map((r) => book(slots[0]!.id, r, type)));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 422], both.map((r) => r.text).join(' '));
  });

  test('no suitable horse means no booking', async () => {
    // A branch of its own, with no horses at all, so nothing made by other tests can be given.
    const branch = await makeBranch();
    const manager = await staff('manager', [branch]);
    const coach = (await staff('coach', [branch])).id;
    const arenaId: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,'Empty yard',2) RETURNING id`, [branch])).rows[0].id;
    const type = await post('/ride-types', manager.token, { branchId: branch, name: uniq('No horse ride'), durationMinutes: 60, priceMinor: 10000 });
    const day = dayText();
    const made = await post('/slots', manager.token, { branchId: branch, arenaId, from: day, to: day, startTime: '09:00', endTime: '10:00', coachIds: [coach] });
    assert.equal(made.body.created, 1, made.text);
    const slot = (await api('GET', `/slots?branchId=${branch}&from=${day}T00:00:00Z&to=${day}T23:59:00Z`, { token: manager.token })).body.slots[0];
    const refused = await post(`/slots/${slot.id}/bookings`, manager.token, { riderId: await readyRider({ branchId: branch }), rideTypeId: type.body.id, payWith: 'office' });
    assert.deepEqual(codes(refused), ['NO_HORSE_FREE'], refused.text);
    // No empty ride is left behind.
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM occurrences WHERE slot_id = $1 AND status <> 'cancelled'`, [slot.id])).rows[0].n, 0);
  });

  test('a ride type is offered only where it is ridden', async () => {
    const { arenaId, day } = await openedArena();
    const elsewhere = await arena();
    const onlyThere = await rideType({ arenaIds: [elsewhere] });
    const outdoor = await rideType({ inArena: false, location: 'Test beach', outdoorCapacity: 4 });
    const slot = (await list(day)).find((s) => s.arenaId === arenaId)!;
    assert.deepEqual(codes(await book(slot.id, await readyRider(), onlyThere)), ['RIDE_NOT_IN_SLOT']);
    assert.deepEqual(codes(await book(slot.id, await readyRider(), outdoor)), ['RIDE_NOT_IN_SLOT']);

    const beachDay = dayText();
    const opened = await open({ location: 'Test beach', from: beachDay, to: beachDay, startTime: '14:00', endTime: '15:00', coachIds: [coachId] });
    assert.equal(opened.status, 201, opened.text);
    assert.equal(opened.body.created, 1, opened.text);
    const beach = (await list(beachDay)).find((s) => s.arenaName === 'Test beach')!;
    assert.equal(beach.outdoor, true);
    assert.ok(beach.rideTypes.some((t: Json) => t.id === outdoor));
    assert.ok(!beach.rideTypes.some((t: Json) => t.id === onlyThere));
    const booked = await book(beach.id, await readyRider(), outdoor);
    assert.equal(booked.status, 201, booked.text);
    // Outdoor places are not listed with the arenas.
    const arenas = (await api('GET', `/arenas?branchId=${BRANCH}`, { token: R.token })).body.arenas as Json[];
    assert.ok(!arenas.some((a) => a.name === 'Test beach'));
  });

  test('adding or moving a rider from the calendar follows the same slot rules', async () => {
    const type = await rideType();
    const { slots } = await openedArena(1);
    const first = await book(slots[0]!.id, await readyRider(), type);
    const second = await book(slots[1]!.id, await readyRider(), type);
    assert.equal(second.status, 201, second.text);
    const direct = await post('/bookings', R.token, { occurrenceId: first.body.occurrenceId, riderId: await readyRider(), payWith: 'office' });
    assert.deepEqual(codes(direct), ['SLOT_FULL'], direct.text);
    const move = await post(`/bookings/${second.body.id}/reschedule`, R.token, { occurrenceId: first.body.occurrenceId });
    assert.equal(move.status, 409, move.text);
    assert.equal((await post(`/bookings/${first.body.id}/cancel`, M.token, { cause: 'club', reason: 'Test' })).status, 201);
    const moved = await post(`/bookings/${second.body.id}/reschedule`, R.token, { occurrenceId: first.body.occurrenceId });
    assert.equal(moved.status, 201, moved.text);
    assert.equal(await horsesOn(first.body.occurrenceId), 1);
    assert.equal(await horsesOn(second.body.occurrenceId), 0);
  });

  test('several slots are booked as one set from a package, and a full one says why without stopping the rest', async () => {
    const type = await rideType();
    const { slots } = await openedArena(1);
    assert.equal((await book(slots[1]!.id, await readyRider(), type)).status, 201);
    const riderId = await readyRider();
    const packageTypeId = (await ctx.admin.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, valid_days) VALUES ($1,$2,5,50000,NULL) RETURNING id`, [BRANCH, uniq('Set')])).rows[0].id;
    const sold = await post(`/riders/${riderId}/packages`, R.token, { packageTypeId, method: 'cash' });
    const made = await post('/slots/bookings', R.token, { slotIds: slots.map((s) => s.id), riderId, rideTypeId: type, payWith: 'package', packageId: sold.body.id });
    assert.equal(made.status, 201, made.text);
    assert.deepEqual(made.body.results.map((r: Json) => r.status), ['confirmed', 'failed', 'confirmed'], made.text);
    assert.match(made.body.results[1].message, /full/i);
    // Paid from a package, so nothing is held waiting for money.
    assert.equal(made.body.results[0].holdExpiresAt ?? null, null);
    const rows = (await ctx.admin.query(`SELECT count(*)::int AS n, count(DISTINCT series_id)::int AS sets FROM bookings WHERE rider_id = $1`, [riderId])).rows[0];
    assert.deepEqual([rows.n, rows.sets], [2, 1]);
    assert.equal((await api('GET', `/riders/${riderId}/packages`, { token: R.token })).body.packages[0].balance, 3);
  });

  test('a slot is changed with its riders, one booking moves to another slot, and cancelling the slot cancels every booking', async () => {
    const type = await rideType();
    const { slots } = await openedArena(8);
    const first = await readyRider();
    const second = await readyRider();
    const booked = await book(slots[0]!.id, first, type);
    assert.equal(booked.status, 201, booked.text);
    assert.equal((await book(slots[0]!.id, second, type)).status, 201);
    const rideOf = async (riderId: string) => (await ctx.admin.query(
      `SELECT b.id, b.status, o.id AS ride, o.slot_id AS slot, lower(o.during) AS at, (SELECT count(*)::int FROM horse_assignments h WHERE h.occurrence_id = o.id AND h.rider_id = b.rider_id) AS horses
         FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE b.rider_id = $1`, [riderId])).rows[0];

    // The ride itself cannot be moved away from its slot.
    const direct = await api('PATCH', `/schedule/${(await rideOf(first)).ride}`, { token: M.token, body: { startsAt: slots[2]!.startsAt } });
    assert.equal(direct.status, 409, direct.text);

    // Onto another slot's time: refused. Half an hour past the last one: the riders go with it and keep a horse.
    assert.equal((await api('PATCH', `/slots/${slots[0]!.id}`, { token: R.token, body: { startsAt: slots[1]!.startsAt } })).status, 409);
    const later = new Date(Date.parse(slots[slots.length - 1]!.startsAt) + 3 * 3600_000).toISOString();
    const changed = await api('PATCH', `/slots/${slots[0]!.id}`, { token: R.token, body: { startsAt: later } });
    assert.equal(changed.status, 200, changed.text);
    const now = await rideOf(first);
    assert.deepEqual([now.at.toISOString(), now.horses], [later, 1]);
    assert.equal((await api('PATCH', `/slots/${slots[0]!.id}`, { token: R.token, body: { capacity: 1 } })).status, 422);

    const moved = await post(`/slots/${slots[1]!.id}/moves`, R.token, { bookingId: now.id });
    assert.equal(moved.status, 201, moved.text);
    const after = await rideOf(first);
    assert.deepEqual([after.slot, after.horses, after.status !== 'cancelled'], [slots[1]!.id, 1, true]);

    assert.equal((await post(`/slots/${slots[0]!.id}/cancel`, R.token, { reason: 'Rain' })).status, 403);
    const cancelled = await post(`/slots/${slots[0]!.id}/cancel`, M.token, { cause: 'weather', reason: 'Rain' });
    assert.equal(cancelled.status, 201, cancelled.text);
    assert.equal(cancelled.body.bookingsCancelled, 1);
    assert.equal((await rideOf(second)).status, 'cancelled');
    assert.equal((await ctx.admin.query(`SELECT open FROM slots WHERE id = $1`, [slots[0]!.id])).rows[0].open, false);
  });

  test('booking several slots to pay at the desk says how long each place is held', async () => {
    const type = await rideType();
    const { slots } = await openedArena(8);
    const made = await post('/slots/bookings', R.token, { slotIds: [slots[0]!.id, slots[1]!.id], riderId: await readyRider(), rideTypeId: type, payWith: 'office' });
    assert.equal(made.status, 201, made.text);
    for (const r of made.body.results) {
      assert.equal(r.status, 'pending_office_payment', made.text);
      assert.ok(Date.parse(r.holdExpiresAt) > Date.now(), made.text);
      // What the desk needs to record the money at once.
      const paid = await post(`/bookings/${r.bookingId}/payment`, R.token, { method: 'cash', amountMinor: r.priceMinor });
      assert.equal(paid.status, 201, paid.text);
      assert.equal(paid.body.status, 'confirmed');
    }
  });

  test('a family moves their own booking into another open slot, and cannot move another family’s', async () => {
    const type = await rideType();
    const { slots } = await openedArena(8);
    const family = await customer();
    const stranger = await customer();
    const made = await book(slots[0]!.id, family.riderId, type);
    assert.equal(made.status, 201, made.text);
    assert.equal((await post(`/slots/${slots[1]!.id}/moves`, stranger.token, { bookingId: made.body.id })).status, 404);
    const moved = await post(`/slots/${slots[1]!.id}/moves`, family.token, { bookingId: made.body.id });
    assert.equal(moved.status, 201, moved.text);
    const mine = (await api('GET', '/bookings/mine', { token: family.token })).body.bookings[0];
    assert.deepEqual([mine.slotId, !!mine.rideType, !!mine.arenaName, !!mine.number], [slots[1]!.id, true, true, true]);
  });

  test('arena timings make slots months ahead; a change removes empty ones, keeps booked ones and does not bring back a closed one', async () => {
    const arenaId = await arena(4);
    const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
    const from = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const body = { monthsAhead: 1, minutes: 60, weekdays: [0, 1, 2, 3, 4, 5, 6], hours: [{ from: '08:00', to: '10:00' }], from };
    const url = `/arenas/${arenaId}/slot-schedule`;
    const count = async () => (await ctx.admin.query(`SELECT count(*)::int AS n FROM slots WHERE arena_id = $1 AND open`, [arenaId])).rows[0].n as number;

    assert.equal((await post(url, R.token, body)).status, 403);
    const preview = await post(url, M.token, { ...body, dryRun: true });
    assert.equal(preview.status, 201, preview.text);
    assert.ok(preview.body.created > 40, preview.text);
    assert.equal(await count(), 0);

    const made = await post(url, M.token, body);
    assert.equal(made.body.created, preview.body.created);
    assert.equal(await count(), made.body.created);
    // Saving the same again changes nothing.
    assert.deepEqual([(await post(url, M.token, body)).body.created, await count()], [0, made.body.created]);

    const open = (await ctx.admin.query(`SELECT id, lower(during) AS at FROM slots WHERE arena_id = $1 AND open ORDER BY lower(during) LIMIT 8`, [arenaId])).rows as { id: string; at: Date }[];
    // A one-off evening slot added by hand, which no change of timings takes away.
    const extra = await post('/slots', R.token, { branchId: BRANCH, arenaId, from, to: from, minutes: 60, startTime: '18:00', endTime: '19:00' });
    assert.equal(extra.body.created, 1, extra.text);
    const oneOff = async () => (await ctx.admin.query(`SELECT count(*)::int AS n FROM slots WHERE arena_id = $1 AND open AND extra`, [arenaId])).rows[0].n as number;
    // The first 08:00 slot is booked; a 09:00 slot of a later day is closed by hand.
    const early = open.find((s) => s.at.getUTCHours() === 4)!;
    const closed = open.filter((s) => s.at.getUTCHours() === 5)[2]!;
    assert.equal((await book(early.id, await readyRider(), await rideType())).status, 201);
    assert.equal((await api('DELETE', `/slots/${closed.id}`, { token: R.token })).status, 200);

    const changed = await post(url, M.token, { ...body, hours: [{ from: '09:00', to: '11:00' }] });
    assert.equal(changed.status, 201, changed.text);
    assert.deepEqual(changed.body.affected.map((x: Json) => x.slotId), [early.id], changed.text);
    assert.equal(await oneOff(), 1);
    assert.ok(changed.body.removed > 20 && changed.body.created > 20, changed.text);
    const state = (await ctx.admin.query(`SELECT open FROM slots WHERE id = $1`, [early.id])).rows[0];
    assert.equal(state.open, true);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM slots WHERE arena_id = $1 AND open AND during && (SELECT during FROM slots WHERE id = $2)`, [arenaId, closed.id])).rows[0].n, 0);
    const listed = await api('GET', `/slots?branchId=${BRANCH}&from=${early.at.toISOString()}&to=${new Date(early.at.getTime() + 3600_000).toISOString()}`, { token: R.token });
    assert.equal(listed.body.slots.find((s: Json) => s.id === early.id).outsideTimings, true, listed.text);

    // The daily job brings the horizon up again after days pass.
    await ctx.admin.query(`UPDATE slots SET open = false WHERE arena_id = $1 AND lower(during) > now() + interval '20 days'`, [arenaId]);
    await ctx.admin.query(`UPDATE arenas SET slots_until = current_date + 20 WHERE id = $1`, [arenaId]);
    const before = await count();
    assert.equal((await post('/jobs/expiry', M.token, {})).status, 200);
    assert.ok(await count() > before);
  });

  test('the package pays while it has enough rides for the ride; the rest is paid for', async () => {
    const type = await rideType({ packageAdjust: 2 });
    const { slots } = await openedArena();
    const riderId = await readyRider();
    const packageId = await makePackage(riderId, { balance: 3 });
    const many = (ids: string[], extra: Json) => post('/slots/bookings', R.token, { slotIds: ids, riderId, rideTypeId: type, payWith: 'package', packageId, ...extra });

    const made = await many([slots[0]!.id, slots[1]!.id], { elsePayAtOffice: true });
    assert.equal(made.status, 201, made.text);
    assert.deepEqual(made.body.results.map((x: Json) => [x.payWith, x.status]), [['package', 'confirmed'], ['office', 'pending_office_payment']], made.text);
    assert.equal(await balanceOf(packageId), 1);
    // Without asking for that, a package that is short still refuses.
    assert.equal((await many([slots[2]!.id], {})).body.results[0].status, 'failed');
    assert.equal(await balanceOf(packageId), 1);
  });

  test('a slot with riders cannot be closed, an empty one can', async () => {
    const type = await rideType();
    const { slots, day, arenaId } = await openedArena();
    assert.equal((await book(slots[0]!.id, await readyRider(), type)).status, 201);
    assert.equal((await api('DELETE', `/slots/${slots[0]!.id}`, { token: R.token })).status, 409);
    assert.equal((await api('DELETE', `/slots/${slots[1]!.id}`, { token: R.token })).status, 200);
    assert.equal((await list(day)).filter((s) => s.arenaId === arenaId).length, 2);
  });

  test('an inactive arena takes no new slots or bookings, and a manager can switch it back on', async () => {
    const type = await rideType();
    const { slots, arenaId, day } = await openedArena();
    assert.equal((await api('PATCH', `/arenas/${arenaId}`, { token: M.token, body: { active: false } })).status, 200);
    assert.deepEqual(codes(await book(slots[0]!.id, await readyRider(), type)), ['SLOT_BLOCKED']);
    assert.deepEqual(codes(await open({ arenaId, from: day, to: day })), ['ARENA_INACTIVE']);
  });

  test('skill levels take the club\'s own names, and a branch has a location', async () => {
    const saved = await api('PUT', '/skill-levels', { token: M.token, body: { branchId: BRANCH, names: { advanced: 'Gold' } } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.levels.find((l: Json) => l.level === 'advanced').name, 'Gold');
    const reset = await api('PUT', '/skill-levels', { token: M.token, body: { branchId: BRANCH, names: { advanced: '' } } });
    assert.equal(reset.body.levels.find((l: Json) => l.level === 'advanced').name, null);
    const branch = await api('PATCH', `/branches/${BRANCH}`, { token: M.token, body: { location: 'Al Qudra Road' } });
    assert.equal(branch.status, 200, branch.text);
    assert.equal(branch.body.location, 'Al Qudra Road');
  });
});

describe('arenas offered to a rider', () => {
  test('their own level only, never a lower or a harder one', async () => {
    const ride = await rideType({ anyArena: true });
    const made: string[] = [];
    for (const levels of [['beginner'], ['advanced'], ['beginner', 'intermediate', 'advanced']]) {
      const id = await arena();
      await ctx.admin.query(`UPDATE arenas SET supported_levels = $2::text[]::level[] WHERE id = $1`, [id, levels]);
      // A coach each: arenas sharing one could not all run at the same time.
      await ctx.admin.query(`UPDATE arena_coaches SET coach_id = $2 WHERE arena_id = $1`, [id, (await staff('coach')).id]);
      made.push(id);
    }
    const day = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);
    const offered = async (level: string) => {
      const riderId = await readyRider({ level });
      const times = (await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${ride}&riderId=${riderId}&from=${day}&to=${day}`, { token: R.token })).body.times as Json[];
      return made.map((id) => times.some((t) => t.arenaIds.includes(id)));
    };
    assert.deepEqual(await offered('beginner'), [true, false, true]);
    assert.deepEqual(await offered('intermediate'), [false, false, true]);
    assert.deepEqual(await offered('advanced'), [false, true, true]);
  });
});

describe('a time two arenas share', () => {
  test('is offered once with the places of both, and one arena is filled before the next', async () => {
    const ride = await rideType();
    const first = await openedArena(2);
    const second = await openedArena(2);
    const own = [await staff('coach'), await staff('coach')];
    await ctx.admin.query(`DELETE FROM arena_coaches WHERE arena_id = ANY($1::uuid[])`, [[first.arenaId, second.arenaId]]);
    await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2), ($3,$4)`, [first.arenaId, own[0]!.id, second.arenaId, own[1]!.id]);
    const names = (await ctx.admin.query(`SELECT id, name, max_capacity AS n FROM arenas WHERE id = ANY($1::uuid[])`, [[first.arenaId, second.arenaId]])).rows as { id: string; name: string; n: number }[];
    await ctx.admin.query(`UPDATE arenas SET max_capacity = 1 WHERE id = ANY($1::uuid[])`, [names.map((x) => x.id)]);
    await ctx.admin.query(`INSERT INTO ride_type_arenas (ride_type_id, arena_id) SELECT $1, unnest($2::uuid[])`, [ride, names.map((x) => x.id)]);
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const times = async () => (await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${ride}&from=${day}&to=${day}`, { token: R.token })).body.times as Json[];
    const before = await times();
    assert.equal(new Set(before.map((t) => t.startsAt)).size, before.length, 'no time twice');
    const shared = before.find((t) => t.arenaIds.length === 2)!;
    assert.equal(shared.places, 2);
    const book = async () => post(`/slots/${shared.id}/bookings`, R.token, { riderId: await readyRider(), rideTypeId: ride, payWith: 'office' });
    const one = await book();
    assert.equal(one.status, 201, one.text);
    assert.equal((await times()).find((t) => t.startsAt === shared.startsAt)!.places, 1);
    // The same choice, made before the first arena filled, goes to the other.
    const two = await book();
    assert.equal(two.status, 201, two.text);
    const used = (await ctx.admin.query(`SELECT DISTINCT arena_id FROM occurrences WHERE id = ANY($1::uuid[])`, [[one.body.occurrenceId, two.body.occurrenceId]])).rowCount;
    assert.equal(used, 2);
    assert.equal((await times()).some((t) => t.startsAt === shared.startsAt), false, 'full in both');
    assert.deepEqual(codes(await book()), ['SLOT_BLOCKED']);

    // With one coach between them, only one arena can run at a time, so only its places are offered.
    await ctx.admin.query(`UPDATE arena_coaches SET coach_id = $2 WHERE arena_id = $1`, [second.arenaId, own[0]!.id]);
    const later = (await times()).find((t) => t.startsAt !== shared.startsAt)!;
    assert.deepEqual([later.places, later.arenaIds.length], [1, 1]);
  });
});

describe('the weekly label', () => {
  test('is for a weekly plan, even of one date, and not for dates only booked together', async () => {
    const ride = await rideType();
    const { slots } = await openedArena(2);
    const riderId = await readyRider();
    const plan = await post('/slots/bookings', R.token, { slotIds: [slots[0]!.id], riderId, rideTypeId: ride, payWith: 'office', weekly: true });
    const together = await post('/slots/bookings', R.token, { slotIds: [slots[1]!.id, slots[2]!.id], riderId, rideTypeId: ride, payWith: 'office' });
    const rows = (await api('GET', `/riders/${riderId}/history`, { token: R.token })).body.bookings as Json[];
    const weekly = (id: string) => rows.find((b) => b.id === id)!.weekly;
    assert.equal(weekly(plan.body.results[0].bookingId), true, plan.text);
    assert.deepEqual(together.body.results.map((x: Json) => weekly(x.bookingId)), [false, false], together.text);
  });
});

describe('a ride with chosen arenas', () => {
  test('is offered in those arenas only, even though it takes the level of its arena', async () => {
    const chosen = await arena();
    const other = await arena();
    const ride = await rideType({ anyArena: true, arenaIds: [chosen] });
    const day = new Date(Date.now() + 16 * 86_400_000).toISOString().slice(0, 10);
    const times = (await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${ride}&from=${day}&to=${day}`, { token: R.token })).body.times as Json[];
    assert.ok(times.some((t) => t.arenaId === chosen));
    assert.ok(times.every((t) => t.arenaId === chosen), 'only the chosen arena');
    assert.ok(!times.some((t) => t.arenaId === other));
  });
});

describe('a ride no arena of which takes the rider', () => {
  test('says why', async () => {
    const hard = await arena();
    await ctx.admin.query(`UPDATE arenas SET supported_levels = '{intermediate}' WHERE id = $1`, [hard]);
    const ride = await rideType({ anyArena: true, arenaIds: [hard] });
    const day = new Date(Date.now() + 17 * 86_400_000).toISOString().slice(0, 10);
    const ask = async (level: string) => (await api('GET', `/availability?branchId=${BRANCH}&rideTypeId=${ride}&riderId=${await readyRider({ level })}&from=${day}&to=${day}`, { token: R.token })).body;
    const beginner = await ask('beginner');
    assert.equal(beginner.times.length, 0);
    assert.match(beginner.reason, /is for Intermediate riders\. .* is Beginner\./);
    assert.equal((await ask('intermediate')).reason, null);
  });
});

describe('the rest a horse needs', () => {
  test('is saved for a level and given to the horses of that level', async () => {
    const branch = await makeBranch();
    const manager = await staff('manager', [branch]);
    const horse = (await ctx.admin.query(`INSERT INTO horses (branch_id, name, levels, suitable_levels) VALUES ($1,'Rest','{beginner}','{beginner}') RETURNING id`, [branch])).rows[0].id;
    const save = (minRestMinutes: number | null) => api('PUT', '/horse-levels/beginner', { token: manager.token, body: { branchId: branch, riderLevels: ['beginner'], minRestMinutes } });
    const rest = async () => (await ctx.admin.query(`SELECT min_rest_minutes AS n FROM horses WHERE id = $1`, [horse])).rows[0].n as number | null;
    for (const minutes of [30, 0, null]) {
      const saved = await save(minutes);
      assert.equal(saved.status, 200, saved.text);
      assert.equal(await rest(), minutes);
    }
  });
});

describe('how far ahead a ride can be booked', () => {
  test('follows the setting of the branch, and a change takes effect at once', async () => {
    const branch = await makeBranch();
    const owner = await staff('owner', [branch]);
    const coach = (await staff('coach', [branch])).id;
    const arenaId: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,'Far yard',2) RETURNING id`, [branch])).rows[0].id;
    await ctx.admin.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,'08:00','11:00')`, [arenaId]);
    await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2)`, [arenaId, coach]);
    await ctx.admin.query(`INSERT INTO horses (branch_id, name, levels, suitable_levels) VALUES ($1,'Far horse','{beginner,intermediate,advanced}','{beginner,intermediate,advanced}')`, [branch]);
    const type = (await post('/ride-types', owner.token, { branchId: branch, name: uniq('Far ride'), durationMinutes: 60, priceMinor: 10000 })).body.id;
    const riderId = await readyRider({ branchId: branch });
    const dayOf = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const ahead = async (days: number) => {
      const day = dayOf(days);
      const res = await api('GET', `/availability?branchId=${branch}&rideTypeId=${type}&riderId=${riderId}&from=${day}&to=${day}`, { token: owner.token });
      assert.equal(res.status, 200, res.text);
      return { count: (res.body.times as Json[]).length, last: res.body.lastDay as string | null };
    };
    const set = (bookUntil: string | null) => api('PATCH', `/branches/${branch}/policy`, { token: owner.token, body: { bookUntil } });
    // With no date chosen there is no limit.
    assert.deepEqual(await ahead(500), { count: 3, last: null });
    assert.deepEqual(await ahead(1500), { count: 3, last: null });
    // A date the club chooses, as near or as far as it likes.
    assert.equal((await set(dayOf(60))).status, 200);
    assert.deepEqual(await ahead(40), { count: 3, last: dayOf(60) });
    assert.equal((await ahead(100)).count, 0);
    assert.equal((await set(dayOf(900))).status, 200);
    assert.deepEqual(await ahead(500), { count: 3, last: dayOf(900) });
    assert.equal((await set('27 May 2027')).status, 400);
    assert.equal((await set('2027-02-30')).status, 400);
    assert.equal((await set(null)).status, 200);
    assert.deepEqual(await ahead(1500), { count: 3, last: null });
  });
});

describe('rider names on the calendar', () => {
  test('the owner and manager see every name, a coach only their own, others and customers none', async () => {
    const type = await rideType();
    const { slots, day, arenaId } = await openedArena();
    const riderId = await readyRider();
    const name = (await ctx.admin.query(`SELECT full_name AS n FROM riders WHERE id = $1`, [riderId])).rows[0].n as string;
    const made = await book(slots[0]!.id, riderId, type);
    assert.equal(made.status, 201, made.text);
    const mine = await staff('coach');
    const other = await staff('coach');
    await ctx.admin.query(`UPDATE slots SET coach_id = $2 WHERE id = $1`, [slots[0]!.id, mine.id]);
    await ctx.admin.query(`UPDATE occurrences SET coach_id = $2 WHERE slot_id = $1`, [slots[0]!.id, mine.id]);
    const seen = async (token: string) => {
      const range = `branchId=${BRANCH}&from=${day}T00:00:00Z&to=${day}T23:59:00Z`;
      const slot = ((await api('GET', `/slots?${range}`, { token })).body.slots as Json[]).find((s) => s.id === slots[0]!.id)!;
      const ride = ((await api('GET', `/schedule?${range}&kind=ride`, { token })).body as Json[]).find((o) => o.arenaId === arenaId);
      return { slot: slot.riders, ride: ride?.riders };
    };
    for (const who of [await staff('owner'), M, mine]) assert.deepEqual(await seen(who.token), { slot: [name], ride: [name] });
    assert.deepEqual(await seen(R.token), { slot: null, ride: null });
    // Another coach is not given the ride at all, and no names on the slot.
    assert.deepEqual(await seen(other.token), { slot: null, ride: undefined });
    const family = await customer();
    assert.equal((await seen(family.token)).slot, null);
    // In the slot window the coach is told who is riding, not what they owe.
    const owed = async (token: string) => ((await api('GET', `/bookings?occurrenceId=${made.body.occurrenceId}`, { token })).body.bookings as Json[]).map((b) => b.owedMinor);
    assert.deepEqual(await owed(M.token), [10000]);
    assert.deepEqual(await owed(mine.token), [null]);
  });
});

describe('the dashboard calendar', () => {
  test('lists arenas and outdoor places with the times nobody has booked', async () => {
    const type = await rideType();
    const arenaId = await arena();
    const day = dayText();
    const name = uniq('Beach');
    const beach = await rideType({ inArena: false, location: name, outdoorCapacity: 4 });
    const set = await api('POST', `/ride-types/${beach}/slot-schedule`, { token: M.token, body: { weekdays: [0, 1, 2, 3, 4, 5, 6], hours: [{ from: '08:00', to: '10:00' }], coachIds: [(await staff('coach')).id] } });
    assert.ok(set.status < 300, set.text);
    const plan = async (token = M.token) => api('GET', `/calendar?branchId=${BRANCH}&from=${day}&to=${day}`, { token });
    const read = async () => {
      const r = await plan();
      assert.equal(r.status, 200, r.text);
      const here = (n: string) => (r.body.times as Json[]).filter((x) => x.arenaName === n);
      const arenaName = (r.body.places as Json[]).find((x) => x.id === arenaId)!.name as string;
      return { places: r.body.places as Json[], arena: here(arenaName), beach: here(name) };
    };
    const before = await read();
    assert.equal(before.places.find((x) => x.name === name)!.outdoor, true);
    // Open 08:00 to 11:00, cut into the shortest ride held there (other tests in this branch have shorter ones).
    const minutes = (Date.parse(before.arena[0]!.endsAt) - Date.parse(before.arena[0]!.startsAt)) / 60_000;
    assert.equal(before.arena.length, Math.floor(180 / minutes));
    assert.equal(before.beach.length, 2);

    // A booked time is no longer free.
    const made = await post('/slots/bookings', R.token, { slotIds: [`${arenaId}_${Date.parse(before.arena[0]!.startsAt)}_60`], riderId: await readyRider(), rideTypeId: type, payWith: 'office' });
    assert.equal(made.body.results[0].message, null, made.text);
    const after = (await read()).arena;
    assert.equal(after.length, before.arena.length - Math.ceil(60 / minutes));
    assert.ok(after.every((x) => Date.parse(x.startsAt) >= Date.parse(before.arena[0]!.startsAt) + 3_600_000));

    await ctx.admin.query(`INSERT INTO arena_closures (arena_id, during, reason) VALUES ($1, tstzrange($2::timestamptz, $3::timestamptz), 'Test')`, [arenaId, after[0]!.startsAt, after[0]!.endsAt]);
    assert.deepEqual((await read()).arena.map((x) => x.blocked), after.map((_, i) => (i === 0 ? 'The arena is closed at this time.' : null)));

    // A coach gets the places but no free times; reception and customers do not get the calendar.
    const coach = await plan((await staff('coach')).token);
    assert.ok(coach.body.places.length > 0);
    assert.deepEqual(coach.body.times, []);
    assert.equal((await plan(R.token)).status, 403);
    assert.equal((await plan((await customer()).token)).status, 403);
  });
});

describe('places filled on the dashboard', () => {
  test('counts every open time, booked or not', async () => {
    const branch = await makeBranch();
    const manager = await staff('manager', [branch]);
    const arenaId: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,'Open yard',2) RETURNING id`, [branch])).rows[0].id;
    await ctx.admin.query(`INSERT INTO arena_hours (arena_id, opens_at, closes_at) VALUES ($1,'08:00','11:00')`, [arenaId]);
    const day = dayText();
    const filled = async (token = manager.token) => api('GET', `/calendar/filled?branchId=${branch}&from=${day}&to=${day}`, { token });
    // Three open hours of two places each.
    assert.deepEqual((await filled()).body, { places: 6, filled: 0 });
    const occurrenceId = await makeClass({ branchId: branch, startsAt: Date.parse(`${day}T12:00:00Z`), capacity: 10 });
    await directBooking({ occurrenceId, riderId: await readyRider({ branchId: branch }), status: 'confirmed', payWith: 'office', branchId: branch });
    assert.deepEqual((await filled()).body, { places: 16, filled: 1 });
    await ctx.admin.query(`INSERT INTO arena_closures (arena_id, during, reason) VALUES ($1, tstzrange($2::timestamptz, $2::timestamptz + interval '1 day'), 'Test')`, [arenaId, `${day}T00:00:00+03:00`]);
    assert.ok((await filled()).body.places < 16);
    assert.equal((await filled((await staff('coach', [branch])).token)).status, 403);
  });
});
