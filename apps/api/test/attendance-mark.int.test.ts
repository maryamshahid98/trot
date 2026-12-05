import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ctx, startApp, stopApp } from './helpers.ts';
import { balanceOf, codes, makeClass, makePackage, readyRider } from './booking-helpers.ts';
import { directBooking, MIN, post, staff, statusOf } from './flow-helpers.ts';

before(startApp);
after(stopApp);

const DAY = 24 * 60;
const rideAt = (inMin: number, coachId: string) => makeClass({ startsAt: Date.now() + inMin * MIN, hours: 1, coachId });
const mark = (booking: string, token: string, attendance: string) => post(`/bookings/${booking}/mark`, token, { attendance });

describe('POST /bookings/:id/mark', () => {
  test('a coach marks their own rider present, then corrects it, and the package ride stays used', async () => {
    const coach = await staff('coach');
    const riderId = await readyRider();
    const packageId = await makePackage(riderId, { balance: 5 });
    const b = await directBooking({ occurrenceId: await rideAt(-180, coach.id), riderId, payWith: 'package', packageId });
    const first = await mark(b, coach.token, 'present');
    assert.equal(first.status, 201, first.text);
    assert.equal(await statusOf(b), 'completed');
    const used = await balanceOf(packageId);
    assert.equal(used, 4);
    assert.equal((await mark(b, coach.token, 'late')).status, 201);
    assert.equal((await mark(b, coach.token, 'absent')).status, 201);
    assert.equal(await statusOf(b), 'no_show');
    // By default a no-show uses the ride, so no count changes with any correction.
    assert.equal(await balanceOf(packageId), used);
  });

  test("another coach cannot, and a ride still to come cannot be marked", async () => {
    const coach = await staff('coach');
    const b = await directBooking({ occurrenceId: await rideAt(-30, coach.id), riderId: await readyRider() });
    assert.equal((await mark(b, (await staff('coach')).token, 'present')).status, 404);
    const soon = await directBooking({ occurrenceId: await rideAt(30, coach.id), riderId: await readyRider() });
    const early = await mark(soon, coach.token, 'absent');
    assert.equal(early.status, 409, early.text);
    assert.equal((await mark(soon, coach.token, 'present')).status, 201);
    const later = await directBooking({ occurrenceId: await rideAt(3 * DAY, coach.id), riderId: await readyRider() });
    assert.deepEqual(codes(await mark(later, coach.token, 'present')), ['CHECKIN_TOO_EARLY']);
  });

  test('after the next day only a manager or the owner may', async () => {
    const coach = await staff('coach');
    const old = await readyRider();
    // Its own name: other tests search the bookings list by rider name and must not find this old booking.
    await ctx.admin.query(`UPDATE riders SET full_name = 'Closed attendance rider' WHERE id = $1`, [old]);
    const b = await directBooking({ occurrenceId: await rideAt(-3 * DAY, coach.id), riderId: old });
    const refused = await mark(b, coach.token, 'present');
    assert.equal(refused.status, 403, refused.text);
    assert.deepEqual(codes(refused), ['ATTENDANCE_CLOSED']);
    assert.equal((await mark(b, (await staff('manager')).token, 'present')).status, 201);
    assert.equal(await statusOf(b), 'completed');
  });
});
