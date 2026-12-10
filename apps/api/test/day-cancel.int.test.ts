// "Cancel rides": a day's rides in the places chosen are cancelled, and those places take no bookings that day.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeArena, randomDay, startApp, stopApp } from './helpers.ts';
import { codes, HOUR, makeClass } from './booking-helpers.ts';
import { customer, directBooking, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

test('rides in the chosen places are listed, then cancelled with everyone told, and the day is blocked for those places only', async () => {
  const manager = await staff('manager');
  const [first, second] = [await makeArena(), await makeArena()];
  const day = randomDay();
  const date = new Date(day + 12 * HOUR).toISOString().slice(0, 10);
  const family = await customer();
  const ride = await makeClass({ startsAt: day + 12 * HOUR, arenaId: first });
  const other = await makeClass({ startsAt: day + 12 * HOUR, arenaId: second });
  const booking = await directBooking({ occurrenceId: ride, riderId: family.riderId });
  const want = { branchId: BRANCH, date, placeIds: [first] };
  const statusOf = async (id: string) => (await ctx.admin.query(`SELECT status FROM occurrences WHERE id = $1`, [id])).rows[0].status;

  for (const who of ['reception', 'coach']) assert.equal((await post('/day-cancel', (await staff(who)).token, { ...want, reason: 'Rain' })).status, 403);
  const preview = await post('/day-cancel/preview', manager.token, want);
  assert.equal(preview.status, 201, preview.text);
  assert.deepEqual(preview.body.rides.map((r: Json) => [r.id, r.riders.length]), [[ride, 1]]);
  assert.equal(await statusOf(ride), 'published');
  assert.equal((await post('/day-cancel', manager.token, want)).status, 400, 'a reason is required');

  const done = await post('/day-cancel', manager.token, { ...want, reason: 'Heavy rain' });
  assert.equal(done.status, 201, done.text);
  assert.equal(done.body.ridesCancelled, 1);
  assert.deepEqual([await statusOf(ride), await statusOf(other)], ['cancelled', 'published']);
  assert.equal((await ctx.admin.query(`SELECT status FROM bookings WHERE id = $1`, [booking])).rows[0].status, 'cancelled');
  const mail = (await ctx.admin.query(`SELECT 1 FROM notification_outbox WHERE account_id = $1 AND event = 'class.cancelled'`, [family.id])).rowCount;
  assert.equal(mail, 1);

  const listed = await api('GET', `/day-cancel?branchId=${BRANCH}&date=${date}`, { token: manager.token });
  assert.deepEqual(listed.body.blocked.filter((x: Json) => [first, second].includes(x.placeId)).map((x: Json) => [x.placeId, x.reason]), [[first, 'Heavy rain']]);
  // Nothing new can be put there that day.
  const coach = (await ctx.admin.query(`SELECT coach_id FROM occurrences WHERE id = $1`, [other])).rows[0].coach_id;
  const again = await post('/schedule', manager.token, { branchId: BRANCH, title: 'Again', arenaId: first, coachId: coach, format: 'group', minLevel: 'beginner', capacity: 2, priceMinor: 100, startsAt: new Date(day + 15 * HOUR).toISOString(), endsAt: new Date(day + 16 * HOUR).toISOString(), status: 'published' });
  assert.ok(again.status >= 400 && codes(again).some((x) => /CLOS/.test(x)), again.text);

  const past = await post('/day-cancel/preview', manager.token, { branchId: BRANCH, date: '2020-01-01' });
  assert.equal(past.status, 422);
});
