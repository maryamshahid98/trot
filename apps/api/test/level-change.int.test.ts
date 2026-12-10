// Changing a rider's level cancels the rides they had booked ahead, once the manager has said so.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, randomDay, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, DAY, HOUR, makeClass } from './booking-helpers.ts';
import { customer, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

test('a level change lists the rides ahead, refuses until told, then cancels them and returns them to the package', async () => {
  const manager = await staff('manager');
  const { riderId } = await customer();
  const type = (await ctx.admin.query(`INSERT INTO package_types (branch_id, name, classes, price_minor, valid_days) VALUES ($1,$2,10,100000,NULL) RETURNING id`, [BRANCH, `Level ${Date.now()}`])).rows[0].id;
  const pack = (await post(`/riders/${riderId}/packages`, manager.token, { packageTypeId: type, method: 'cash' })).body.id;
  const day = randomDay();
  for (const startsAt of [day + 8 * HOUR, day + DAY + 8 * HOUR]) {
    const booked = await post('/bookings', manager.token, { occurrenceId: await makeClass({ startsAt }), riderId, payWith: 'package', packageId: pack });
    assert.equal(booked.status, 201, booked.text);
  }
  assert.equal(await balanceOf(pack), 8);
  const state = async () => (await ctx.admin.query(`SELECT r.level::text AS level, array_agg(b.status::text) AS bookings FROM riders r JOIN bookings b ON b.rider_id = r.id WHERE r.id = $1 GROUP BY r.level`, [riderId])).rows[0];
  const change = { level: 'intermediate', reason: 'Ready to move up' };

  const preview = await api('GET', `/riders/${riderId}/level-preview?level=intermediate`, { token: manager.token });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.rides.length, 2);
  assert.equal((await api('GET', `/riders/${riderId}/level-preview?level=intermediate`, { token: (await staff('reception')).token })).status, 403);
  const refused = await post(`/riders/${riderId}/level`, manager.token, change);
  assert.equal(refused.status, 409, refused.text);
  assert.deepEqual(codes(refused), ['RIDES_AHEAD']);
  assert.deepEqual(await state(), { level: 'beginner', bookings: ['confirmed', 'confirmed'] });

  const done = await post(`/riders/${riderId}/level`, manager.token, { ...change, cancelRides: true });
  assert.equal(done.status, 201, done.text);
  assert.equal(done.body.ridesCancelled, 2);
  assert.deepEqual(await state(), { level: 'intermediate', bookings: ['cancelled', 'cancelled'] });
  assert.equal(await balanceOf(pack), 10);
  const mail = (await ctx.admin.query(`SELECT DISTINCT n.dedupe_key, n.body FROM notification_outbox n JOIN bookings b ON n.dedupe_key LIKE 'booking:' || b.id || ':cancelled%' WHERE b.rider_id = $1`, [riderId])).rows as Json[];
  assert.ok(mail.length >= 2);
  assert.match(mail[0].body, /level changed to intermediate/);
  const coach = (await ctx.admin.query(`SELECT n.body FROM notification_outbox n WHERE n.event = 'coach.rider_removed' AND n.account_id IN (SELECT o.coach_id FROM occurrences o JOIN bookings b ON b.occurrence_id = o.id WHERE b.rider_id = $1)`, [riderId])).rows as Json[];
  assert.equal(coach.length, 1, 'one message, though they coach both rides');
  assert.match(coach[0].body, /taken off these rides/);

  // Now intermediate, they cannot be put into an arena kept for beginners.
  const occurrenceId = await makeClass({ startsAt: randomDay() + 8 * HOUR });
  await ctx.admin.query(`UPDATE arenas SET supported_levels = '{beginner}' WHERE id = (SELECT arena_id FROM occurrences WHERE id = $1)`, [occurrenceId]);
  const wrong = await post('/bookings', manager.token, { occurrenceId, riderId, payWith: 'package', packageId: pack });
  assert.deepEqual(codes(wrong), ['ARENA_NOT_FOR_LEVEL'], wrong.text);
});
