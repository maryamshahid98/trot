import { UNPAID_LIMIT_ON } from '../src/bookings/unpaid-limit.ts';
import { APP_CONFIG } from '../src/config/env.ts';
// What the customer website needs: signing up, Google sign-in, weekly bookings and calendar files.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { api, BRANCH, ctx, makeArena, makeBranch, startApp, stopApp } from './helpers.ts';
import { HOUR, makeClass, readyRider } from './booking-helpers.ts';
import { customer, post, staff } from './flow-helpers.ts';

const CLIENT = 'test-client.apps.googleusercontent.com';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createServer(async (_q, res) => res.end(JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] })));
await new Promise<void>((r) => keys.listen(0, '127.0.0.1', () => r()));
process.env.GOOGLE_CLIENT_ID = CLIENT;
process.env.GOOGLE_KEYS_URL = `http://127.0.0.1:${(keys.address() as AddressInfo).port}/`;

before(startApp);
after(async () => {
  await stopApp();
  keys.close();
});

let n = 0;
const address = () => `web${Date.now()}-${n++}@trot-test.invalid`;
const register = (body: object) => api('POST', '/auth/register', { body });
const codeFor = async (email: string) => {
  const r = await ctx.admin.query(`SELECT o.body FROM notification_outbox o JOIN accounts a ON a.id = o.account_id WHERE a.email = $1 AND o.event = 'auth.reset_code' ORDER BY o.id DESC LIMIT 1`, [email]);
  return /code is (\d{6})/.exec(r.rows[0].body)![1]!;
};
const google = (claims: object, o: { audience?: string; key?: typeof privateKey } = {}) =>
  new SignJWT({ email_verified: true, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://accounts.google.com')
    .setAudience(o.audience ?? CLIENT).setIssuedAt().setExpirationTime('5m').sign(o.key ?? privateKey);

describe('signing up', () => {
  test('a new customer gets a code, chooses a password and signs in', async () => {
    const email = address();
    const r = await register({ fullName: 'New Parent', email, branchId: BRANCH });
    assert.equal(r.status, 200, r.text);
    const login = () => api('POST', '/auth/login', { body: { identifier: email, password: 'A-new-password-1' } });
    assert.equal((await login()).status, 401, 'nothing works until the code is used');
    assert.equal((await api('POST', '/auth/reset', { body: { identifier: email, code: await codeFor(email), newPassword: 'A-new-password-1' } })).status, 200);
    const done = await login();
    assert.deepEqual([done.status, done.body.user.role, done.body.user.branchIds], [200, 'customer', [BRANCH]]);
  });

  test('a parent added at the desk keeps that account; a staff account is not duplicated; the answer never differs', async () => {
    const email = address();
    const desk = await post('/accounts/customers', (await staff('reception')).token, { branchId: BRANCH, fullName: 'Desk Parent', email });
    const again = await register({ fullName: 'Someone Else', email: email.toUpperCase(), branchId: BRANCH });
    const rows = (await ctx.admin.query(`SELECT id, full_name FROM accounts WHERE lower(email) = $1`, [email])).rows;
    assert.deepEqual(rows, [{ id: desk.body.id, full_name: 'Desk Parent' }]);
    assert.match(await codeFor(email), /^\d{6}$/);
    const worker = await staff('manager');
    const asStaff = await register({ fullName: 'X', email: worker.email, branchId: BRANCH });
    assert.deepEqual(asStaff.body, again.body);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM accounts WHERE lower(email) = lower($1)`, [worker.email])).rows[0].n, 1);
  });

  test('bad input is refused', async () => {
    for (const b of [{}, { fullName: 'A' }, { fullName: 'A', email: 'nope' }, { fullName: 'A', email: address(), phone: '+966500009999' }, { fullName: '', email: address() }]) {
      assert.equal((await register(b)).status, 400, JSON.stringify(b));
    }
  });
});

describe('Google sign-in', () => {
  test('the sign-in screen is told the client id and the branches', async () => {
    const r = await api('GET', '/auth/options');
    assert.equal(r.body.googleClientId, CLIENT);
    assert.ok(r.body.branches.some((b: { id: string }) => b.id === BRANCH));
  });

  test('a verified Google address signs in, creating the account once', async () => {
    const email = address();
    const credential = await google({ email, name: 'Google Parent' });
    for (let i = 0; i < 2; i++) {
      const r = await api('POST', '/auth/google', { body: { credential, branchId: BRANCH } });
      assert.deepEqual([r.status, r.body.user?.role], [200, 'customer'], r.text);
    }
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM accounts WHERE email = $1`, [email])).rows[0].n, 1);
  });

  test('a forged, foreign or unverified token is refused, and so is a staff address', async () => {
    const other = (await generateKeyPair('RS256')).privateKey;
    const worker = await staff('owner');
    const bad = [
      await google({ email: address() }, { key: other }),
      await google({ email: address() }, { audience: 'another-app' }),
      await google({ email: address(), email_verified: false }),
      await google({ email: worker.email }),
      'not-a-token-at-all-but-long-enough',
    ];
    for (const credential of bad) assert.equal((await api('POST', '/auth/google', { body: { credential, branchId: BRANCH } })).status, 401);
  });
});

describe('weekly bookings and calendar files', () => {
  const week = 7 * 24 * HOUR;
  const start = Date.UTC(2041, 0, 6, 13) + Math.floor(Math.random() * 300) * week;
  const family = async () => {
    const c = await customer();
    const rider = await readyRider();
    await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [c.id, rider]);
    return { ...c, rider };
  };

  test('the free weeks are booked and the others are reported; the calendar lists them', async () => {
    const me = await family();
    const first = await makeClass({ startsAt: start });
    const second = await makeClass({ startsAt: start + week, capacity: 1 });
    const fourth = await makeClass({ startsAt: start + 3 * week });
    const other = await family();
    assert.equal((await post('/bookings', other.token, { occurrenceId: second, riderId: other.rider, payWith: 'office' })).status, 201);

    const look = await post('/bookings/series/preview', me.token, { occurrenceId: first, riderId: me.rider, weeks: 4, payWith: 'office' });
    assert.equal(look.status, 201, look.text);
    assert.deepEqual(look.body.dates.map((d: { state: string }) => d.state), ['available', 'full', 'no_session', 'available']);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM bookings WHERE rider_id = $1`, [me.rider])).rows[0].n, 0, 'looking books nothing');

    const done = await post('/bookings/series', me.token, { occurrenceIds: [first, second, fourth], riderId: me.rider, payWith: 'office' });
    assert.equal(done.status, 201, done.text);
    assert.deepEqual(done.body.results.map((r: { status: string }) => r.status), ['pending_office_payment', 'waitlisted', 'pending_office_payment']);
    assert.equal(done.body.booked, 2);
    const twice = await post('/bookings/series', me.token, { occurrenceIds: [first], riderId: me.rider, payWith: 'office' });
    assert.equal(twice.body.results[0].status, 'failed');

    const file = await api('GET', '/bookings/calendar.ics', { token: me.token });
    assert.equal(file.status, 200, file.text);
    assert.equal(file.text.match(/BEGIN:VEVENT/g)!.length, 2);
    assert.match(file.text, /STATUS:TENTATIVE/);
    assert.equal((await api('GET', `/bookings/calendar.ics?bookingIds=${done.body.results[0].id}`, { token: other.token })).status, 404, 'another family cannot read it');
  });

  test('a family can only repeat-book its own riders', async () => {
    const me = await family();
    const them = await family();
    const klass = await makeClass({ startsAt: start + 20 * week });
    assert.equal((await post('/bookings/series/preview', me.token, { occurrenceId: klass, riderId: them.rider, weeks: 2, payWith: 'office' })).status, 404);
    const r = await post('/bookings/series', me.token, { occurrenceIds: [klass], riderId: them.rider, payWith: 'office' });
    assert.equal(r.body.results[0].status, 'failed');
    assert.equal((await api('POST', '/bookings/series', { body: {} })).status, 401);
  });
});

describe('changing and paying for weekly bookings', () => {
  const week = 7 * 24 * HOUR;
  const base = Date.UTC(2047, 0, 6, 8) + Math.floor(Math.random() * 300) * week;
  type Row = { id: string; status: string; dueMinor: number; receiptNumber: string | null; startsAt: string };

  /** A family with a weekly booking on three dates of a class that also runs two hours later each week. */
  async function weekly(n: number, extra: object = {}) {
    const me = await customer();
    const rider = await readyRider();
    await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [me.id, rider]);
    const title = `Weekly ${Date.now()}-${n}`;
    const make = async (at: number) => {
      const id = await makeClass({ startsAt: at });
      await ctx.admin.query(`UPDATE occurrences SET title = $2, price_minor = 5000 WHERE id = $1`, [id, title]);
      return id;
    };
    const first: string[] = [];
    const later: string[] = [];
    for (let i = 0; i < 3; i++) {
      first.push(await make(base + n * 10 * week + i * week));
      later.push(await make(base + n * 10 * week + i * week + 2 * HOUR));
    }
    const made = await post('/bookings/series', me.token, { occurrenceIds: first, riderId: rider, payWith: 'office', payAtSession: true, ...extra });
    assert.equal(made.body.booked, 3, made.text);
    const look = async (token = me.token) => (await api('GET', `/bookings/series/${made.body.seriesId}`, { token })).body as { bookings: Row[]; dueMinor: number };
    return { me, rider, first, later, seriesId: made.body.seriesId as string, ids: made.body.results.map((r: { id: string }) => r.id) as string[], look };
  }

  test('paying at each session keeps the places; the desk can take everything at once, with a receipt for each date', async () => {
    const w = await weekly(0);
    const held = (await ctx.admin.query(`SELECT bool_and(pay_at_session AND hold_expires_at = upper(o.during)) AS ok FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE b.series_id = $1`, [w.seriesId])).rows[0].ok;
    assert.equal(held, true);
    assert.equal((await w.look()).dueMinor, 15000);
    const desk = await staff('reception');
    const pay = (token: string, amountMinor: number) => post(`/booking-series/${w.seriesId}/payment`, token, { method: 'cash', amountMinor });
    assert.equal((await pay(w.me.token, 15000)).status, 403, 'a family cannot record its own payment');
    assert.equal((await pay(desk.token, 5000)).status, 422);
    assert.equal((await w.look()).dueMinor, 15000, 'a wrong amount records nothing');
    const done = await pay(desk.token, 15000);
    assert.equal(done.status, 201, done.text);
    const after = await w.look();
    assert.equal(after.dueMinor, 0);
    assert.ok(after.bookings.every((b) => b.status === 'confirmed' && b.receiptNumber));
    assert.equal((await pay(desk.token, 15000)).status, 409);
  });

  test('one date can be paid on its own and the rest stay owed', async () => {
    const w = await weekly(1);
    const desk = await staff('reception');
    assert.equal((await post(`/bookings/${w.ids[0]}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 201);
    assert.equal((await w.look()).dueMinor, 10000);
  });

  test('cancel only this date, or all the coming ones', async () => {
    const w = await weekly(2);
    const other = await customer();
    assert.equal((await post(`/bookings/${w.ids[0]}/cancel`, other.token, { scope: 'all' })).status, 404);
    assert.equal((await post(`/bookings/${w.ids[0]}/cancel`, w.me.token, { scope: 'one' })).status, 201);
    assert.deepEqual((await w.look()).bookings.map((b) => b.status), ['cancelled', 'pending_office_payment', 'pending_office_payment']);
    const rest = await post(`/bookings/${w.ids[1]}/cancel`, w.me.token, { scope: 'all' });
    assert.equal(rest.body.cancelled, 2, rest.text);
    assert.equal((await w.look()).dueMinor, 0);
  });

  test('move one date, or all of them to the new time, keeping what was paid', async () => {
    const w = await weekly(3);
    const desk = await staff('reception');
    assert.equal((await post(`/bookings/${w.ids[0]}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 201);
    const one = await post(`/bookings/${w.ids[2]}/reschedule`, w.me.token, { occurrenceId: w.later[2], scope: 'one' });
    assert.equal(one.body.moved, 1, one.text);
    const look = await post(`/bookings/${w.ids[0]}/reschedule/preview`, w.me.token, { occurrenceId: w.later[0], scope: 'all' });
    assert.equal(look.status, 201, look.text);
    assert.deepEqual(look.body.moves.map((m: { ok: boolean }) => m.ok), [true, true, false], 'the third date is already at the later time, so there is nothing two hours after it');
    const all = await post(`/bookings/${w.ids[0]}/reschedule`, w.me.token, { occurrenceId: w.later[0], scope: 'all' });
    assert.equal(all.body.moved, 2, all.text);
    const rows = (await ctx.admin.query(`SELECT id, occurrence_id AS o FROM bookings WHERE series_id = $1`, [w.seriesId])).rows;
    assert.deepEqual(w.ids.map((id) => rows.find((r) => r.id === id).o), w.later);
    assert.ok((await w.look()).bookings[0]!.receiptNumber, 'the receipt stays with the booking');
  });

  test('a family can move a booking right up to the start', async () => {
    const w = await weekly(5);
    await ctx.admin.query(`UPDATE occurrences SET during = tstzrange(now() + interval '5 minutes', now() + interval '65 minutes') WHERE id = (SELECT occurrence_id FROM bookings WHERE id = $1)`, [w.ids[0]]);
    const moved = await post(`/bookings/${w.ids[0]}/reschedule`, w.me.token, { occurrenceId: w.later[0] });
    assert.equal(moved.body.moved, 1, moved.text);
  });

  test('a booking cannot move to a different class, a different price, or by another family', async () => {
    const w = await weekly(4);
    const elsewhere = await makeClass({ startsAt: base + 200 * week });
    const wrong = await post(`/bookings/${w.ids[0]}/reschedule`, w.me.token, { occurrenceId: elsewhere });
    assert.equal(wrong.status, 409, wrong.text);
    await ctx.admin.query(`UPDATE occurrences SET price_minor = 9900 WHERE id = $1`, [w.later[0]]);
    const dearer = await post(`/bookings/${w.ids[0]}/reschedule`, w.me.token, { occurrenceId: w.later[0] });
    assert.ok(dearer.body.problems.some((p: { code: string }) => p.code === 'PRICE_DIFFERS'), dearer.text);
    const other = await customer();
    assert.equal((await post(`/bookings/${w.ids[0]}/reschedule`, other.token, { occurrenceId: w.later[1] })).status, 404);
  });
});

describe('a place held while the rider is in review', () => {
  const week = 7 * 24 * HOUR;
  const base = Date.UTC(2053, 0, 5, 8) + Math.floor(Math.random() * 300) * week;

  /** A family with a new rider who has not been approved, optionally with both papers sent. */
  async function newcomer(sent: boolean) {
    const me = await customer();
    const rider = await readyRider();
    await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [me.id, rider]);
    await ctx.admin.query(`UPDATE riders SET status = 'pending_review' WHERE id = $1`, [rider]);
    await ctx.admin.query(sent ? `UPDATE rider_documents SET status = 'submitted', file_key = gen_random_uuid()::text, file_name = 'form.pdf', file_type = 'application/pdf', file_size = 10, file_sha256 = repeat('a', 64) WHERE rider_id = $1` : `DELETE FROM rider_documents WHERE rider_id = $1`, [rider]);
    const approvePapers = async () => {
      await ctx.admin.query(`UPDATE rider_documents SET status = 'verified' WHERE rider_id = $1`, [rider]);
      await ctx.admin.query(`UPDATE riders SET status = 'active' WHERE id = $1`, [rider]);
    };
    return { ...me, rider, approvePapers };
  }
  const klass = async (n: number, capacity = 3) => {
    const id = await makeClass({ startsAt: base + n * week, capacity });
    await ctx.admin.query(`UPDATE occurrences SET price_minor = 5000 WHERE id = $1`, [id]);
    return id;
  };
  const book = (who: { token: string; rider: string }, occurrenceId: string, extra: object = {}) => post('/bookings', who.token, { occurrenceId, riderId: who.rider, payWith: 'office', ...extra });

  test('without both papers nothing is held', async () => {
    const who = await newcomer(false);
    const r = await book(who, await klass(1));
    assert.equal(r.status, 422, r.text);
  });

  test('the place is held for 24 hours, takes up room, and cannot be paid or used before approval', async () => {
    const desk = await staff('reception'); // on duty before the booking arrives
    const who = await newcomer(true);
    const id = await klass(2, 1);
    const r = await book(who, id);
    assert.deepEqual([r.status, r.body.status], [201, 'in_review'], r.text);
    const hours = (Date.parse(r.body.holdExpiresAt) - Date.now()) / HOUR;
    assert.ok(hours > 23.9 && hours <= 24, String(hours));
    const other = await newcomer(true);
    assert.equal((await book(other, id)).status, 422, 'the place is taken');
    assert.equal((await post(`/bookings/${r.body.id}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 409);
    assert.equal((await post(`/bookings/${r.body.id}/check-in`, desk.token, {})).status, 409);
    const told = (await ctx.admin.query(`SELECT count(*)::int AS n FROM notification_outbox WHERE account_id = $1 AND event = 'review.requested'`, [desk.id])).rows[0].n;
    assert.ok(told >= 1, 'staff are told');
  });

  test('staff approve only once the papers are checked; the family can then pay', async () => {
    const who = await newcomer(true);
    const made = await book(who, await klass(3));
    const desk = await staff('reception');
    const decide = (token: string, body: object) => post(`/bookings/${made.body.id}/review`, token, body);
    assert.equal((await decide(who.token, { decision: 'approve' })).status, 403);
    assert.equal((await decide(desk.token, { decision: 'approve' })).status, 422, 'papers not checked yet');
    const list = await api('GET', `/bookings/reviews?branchId=${BRANCH}`, { token: desk.token });
    assert.ok(list.body.reviews.some((x: { id: string }) => x.id === made.body.id), list.text);
    await who.approvePapers();
    const ok = await decide(desk.token, { decision: 'approve' });
    assert.deepEqual([ok.status, ok.body.status], [201, 'pending_office_payment'], ok.text);
    assert.equal((await decide(desk.token, { decision: 'approve' })).status, 409);
    assert.equal((await post(`/bookings/${made.body.id}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 201);
  });

  test('rejecting needs a reason and releases the place', async () => {
    const who = await newcomer(true);
    const id = await klass(4, 1);
    const made = await book(who, id);
    const desk = await staff('manager');
    assert.equal((await post(`/bookings/${made.body.id}/review`, desk.token, { decision: 'reject' })).status, 400);
    assert.equal((await post(`/bookings/${made.body.id}/review`, desk.token, { decision: 'reject', reason: 'The form is unreadable' })).status, 201);
    assert.equal((await book(await newcomer(true), id)).status, 201);
  });

  test('a suspended rider, or one who fails another rule, is refused outright', async () => {
    const who = await newcomer(true);
    await ctx.admin.query(`UPDATE riders SET status = 'suspended' WHERE id = $1`, [who.rider]);
    assert.equal((await book(who, await klass(5))).status, 422);
  });
});

describe('someone who came to the club first, then signs in online', () => {
  const future = () => Date.UTC(2058, 0, 6, 8) + Math.floor(Math.random() * 3000) * 24 * HOUR;
  const signUp = async (email: string) => {
    await register({ fullName: 'Came In Person', email, branchId: BRANCH });
    await api('POST', '/auth/reset', { body: { identifier: email, code: await codeFor(email), newPassword: 'A-new-password-1' } });
    const r = await api('POST', '/auth/login', { body: { identifier: email, password: 'A-new-password-1' } });
    assert.equal(r.status, 200, r.text);
    return r.body.accessToken as string;
  };
  const deskRider = async (token: string, body: object) => {
    const r = await post('/riders', token, { branchId: BRANCH, fullName: `Walk In ${address()}`, ...body });
    assert.equal(r.status, 201, r.text);
    return r.body.id as string;
  };
  const visible = async (token: string) => ({
    riders: (await api('GET', '/riders/mine', { token })).body.riders.map((x: { id: string }) => x.id) as string[],
    bookings: (await api('GET', '/bookings/mine', { token })).body.bookings.map((x: { id: string }) => x.id) as string[],
  });
  const bookAtDesk = async (token: string, riderId: string) => {
    await ctx.admin.query(`INSERT INTO rider_documents (rider_id, kind, status, signed_at, expires_at) VALUES ($1,'medical_form','verified',now(),'2090-01-01'), ($1,'waiver','verified',now(),NULL)`, [riderId]);
    const r = await post('/bookings', token, { occurrenceId: await makeClass({ startsAt: future() }), riderId, payWith: 'office' });
    assert.equal(r.status, 201, r.text);
    return r.body.id as string;
  };

  test('a parent the desk added as guardian sees the child and the booking', async () => {
    const desk = await staff('reception');
    const email = address();
    const parent = await post('/accounts/customers', desk.token, { branchId: BRANCH, fullName: 'Desk Parent', email });
    const child = await deskRider(desk.token, { dateOfBirth: '2017-03-03', guardianAccountId: parent.body.id, emergencyContact: { name: 'Desk Parent', phone: '+966500001111' } });
    const booking = await bookAtDesk(desk.token, child);
    const seen = await visible(await signUp(email));
    assert.deepEqual([seen.riders, seen.bookings], [[child], [booking]]);
  });

  test('an adult entered with only an email sees their profile and booking; someone else does not', async () => {
    const desk = await staff('reception');
    const email = address();
    const rider = await deskRider(desk.token, { dateOfBirth: '1990-03-03', isWalkIn: true, email: email.toUpperCase() });
    const booking = await bookAtDesk(desk.token, rider);
    assert.deepEqual((await visible(await signUp(address()))).riders, []);
    const seen = await visible(await signUp(email));
    assert.deepEqual([seen.riders, seen.bookings], [[rider], [booking]]);
  });

  test('a child entered with the parent’s email becomes their ward; the same email cannot then be given to another family’s child', async () => {
    const desk = await staff('reception');
    const email = address();
    const mine = await deskRider(desk.token, { dateOfBirth: '2017-03-03', isWalkIn: true, email });
    const parent = await post('/accounts/customers', desk.token, { branchId: BRANCH, fullName: 'Other Parent', email: address() });
    const theirs = await post('/riders', desk.token, { branchId: BRANCH, fullName: `Other Child ${email}`, dateOfBirth: '2017-04-04', guardianAccountId: parent.body.id, email });
    assert.equal(theirs.status, 409, theirs.text);
    const seen = await visible(await signUp(email));
    assert.deepEqual(seen.riders, [mine]);
  });

  test('a profile added after the account exists appears at the next sign-in', async () => {
    const email = address();
    await signUp(email);
    const desk = await staff('reception');
    const rider = await deskRider(desk.token, { dateOfBirth: '1991-05-05', isWalkIn: true, email });
    const again = await api('POST', '/auth/login', { body: { identifier: email, password: 'A-new-password-1' } });
    assert.deepEqual((await visible(again.body.accessToken)).riders, [rider]);
  });
});

describe('unpaid dates, refunds and rejection reasons', () => {
  const week = 7 * 24 * HOUR;
  const base = Date.UTC(2028, 0, 2, 8) + Math.floor(Math.random() * 100) * week;
  async function family() {
    const me = await customer();
    const rider = await readyRider();
    await ctx.admin.query(`INSERT INTO guardian_riders (guardian_account_id, rider_id, has_authority) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [me.id, rider]);
    return { ...me, rider };
  }
  const dates = async (n: number, count: number) => {
    const title = `Limit ${Date.now()}-${n}`;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = await makeClass({ startsAt: base + n * 20 * week + i * week });
      await ctx.admin.query(`UPDATE occurrences SET title = $2, price_minor = 5000 WHERE id = $1`, [id, title]);
      ids.push(id);
    }
    return ids;
  };

  test('a family holds at most four unpaid dates; paying frees room; the desk is not limited', { skip: !UNPAID_LIMIT_ON && 'the unpaid limit is switched off' }, async () => {
    const me = await family();
    const ids = await dates(0, 6);
    const look = await post('/bookings/series/preview', me.token, { occurrenceId: ids[0], riderId: me.rider, weeks: 6, payWith: 'office', payAtSession: true });
    assert.deepEqual(look.body.dates.map((d: { state: string }) => d.state), ['available', 'available', 'available', 'available', 'blocked', 'blocked'], look.text);
    const made = await post('/bookings/series', me.token, { occurrenceIds: ids, riderId: me.rider, payWith: 'office', payAtSession: true });
    assert.equal(made.body.booked, 4, made.text);
    assert.equal(made.body.results[4].problems[0].code, 'PAY_AT_SESSION_LIMIT');
    const one = () => post('/bookings', me.token, { occurrenceId: ids[4], riderId: me.rider, payWith: 'office', payAtSession: true });
    assert.equal((await one()).status, 422);
    const desk = await staff('reception');
    assert.equal((await post(`/bookings/${made.body.results[0].id}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 201);
    assert.equal((await one()).status, 201);
    assert.equal((await post('/bookings', desk.token, { occurrenceId: ids[5], riderId: me.rider, payWith: 'office', payAtSession: true })).status, 201);
  });

  test('two requests at once cannot both take the last unpaid date', { skip: !UNPAID_LIMIT_ON && 'the unpaid limit is switched off' }, async () => {
    const me = await family();
    const ids = await dates(1, 6);
    await post('/bookings/series', me.token, { occurrenceIds: ids.slice(0, 3), riderId: me.rider, payWith: 'office', payAtSession: true });
    const both = await Promise.all([3, 4].map((i) => post('/bookings', me.token, { occurrenceId: ids[i], riderId: me.rider, payWith: 'office', payAtSession: true })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 422]);
  });

  test('the desk lists unpaid bookings and refunds to decide, and a decision removes them', async () => {
    const me = await family();
    const [a, b] = await dates(2, 2);
    const desk = await staff('reception');
    const book = async (occurrenceId: string) => (await post('/bookings', desk.token, { occurrenceId, riderId: me.rider, payWith: 'office' })).body.id as string;
    const first = await book(a!);
    const second = await book(b!);
    const due = async () => (await api('GET', `/bookings/money-due?branchId=${BRANCH}`, { token: desk.token })).body;
    assert.ok((await due()).unpaid.some((x: { bookingId: string }) => x.bookingId === first));
    assert.equal((await api('GET', '/bookings/money-due', { token: me.token })).status, 403);
    for (const id of [first, second]) {
      assert.equal((await post(`/bookings/${id}/payment`, desk.token, { method: 'cash', amountMinor: 5000 })).status, 201);
      assert.equal((await post(`/bookings/${id}/no-refund`, desk.token, { reason: 'too early' })).status, 409, 'not cancelled yet');
      assert.equal((await post(`/bookings/${id}/cancel`, desk.token, { cause: 'club' })).status, 201);
    }
    const listed = await due();
    assert.ok(!listed.unpaid.some((x: { bookingId: string }) => x.bookingId === first));
    const row = listed.refunds.find((x: { bookingId: string }) => x.bookingId === first);
    assert.deepEqual([row.paidMinor, row.dueMinor], [5000, 5000]);
    assert.equal((await post(`/receipts/${row.receiptId}/adjustments`, desk.token, { kind: 'refund', amountMinor: 5000, reason: 'Cancelled' })).status, 201);
    assert.equal((await post(`/bookings/${second}/no-refund`, me.token, { reason: 'x' })).status, 403);
    assert.equal((await post(`/bookings/${second}/no-refund`, desk.token, {})).status, 400);
    assert.equal((await post(`/bookings/${second}/no-refund`, desk.token, { reason: 'Agreed with the family' })).status, 201);
    assert.ok(!(await due()).refunds.some((x: { bookingId: string }) => x.bookingId === first || x.bookingId === second));
  });

  test('the family can read why a booking was not approved', async () => {
    const me = await family();
    await ctx.admin.query(`UPDATE riders SET status = 'pending_review' WHERE id = $1`, [me.rider]);
    const [a] = await dates(3, 1);
    const made = await post('/bookings', me.token, { occurrenceId: a, riderId: me.rider, payWith: 'office' });
    assert.equal(made.body.status, 'in_review', made.text);
    assert.equal((await post(`/bookings/${made.body.id}/review`, (await staff('manager')).token, { decision: 'reject', reason: 'The form is unsigned' })).status, 201);
    const mine = (await api('GET', '/bookings/mine', { token: me.token })).body.bookings;
    assert.equal(mine.find((x: { id: string }) => x.id === made.body.id).reviewNote, 'The form is unsigned');
  });
});

describe('replacing a horse that cannot work', () => {
  const week = 7 * 24 * HOUR;
  const base = Date.UTC(2029, 0, 7, 5) + Math.floor(Math.random() * 100) * week;
  let n = 0;

  /** A ride with two horses, plus a spare approved for the same place. */
  async function setUp() {
    const m = await staff('manager');
    const arenaId = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1, $2, 8) RETURNING id`, [BRANCH, `Swap ${Date.now()}-${n}`])).rows[0].id as string;
    const horse = async () => (await post('/horses', m.token, { branchId: BRANCH, name: `Swap horse ${Date.now()}-${n++}`, suitableLevels: ['beginner'] })).body.id as string;
    const [sick, other, spare] = [await horse(), await horse(), await horse()];
    const ride = await makeClass({ startsAt: base + n * week, arenaId });
    await ctx.admin.query(`UPDATE occurrences SET horse_required = true, capacity = 4 WHERE id = $1`, [ride]);
    for (const id of [sick, other]) assert.equal((await post(`/schedule/${ride}/horses`, m.token, { horseId: id })).status, 201);
    const places = async () => {
      const at = (await ctx.admin.query(`SELECT lower(during) AS s FROM occurrences WHERE id = $1`, [ride])).rows[0].s as Date;
      const q = `/schedule?branchId=${BRANCH}&from=${at.toISOString()}&to=${new Date(at.getTime() + HOUR).toISOString()}`;
      return (await api('GET', q, { token: m.token })).body.find((x: { id: string }) => x.id === ride).places as number;
    };
    const makeSick = () => post(`/horses/${sick}/status`, m.token, { status: 'injured', reason: 'Lame' });
    const upcoming = async () => (await api('GET', `/horses/${sick}/upcoming`, { token: m.token })).body.upcoming as { assignmentId: string; occurrenceId: string; otherHorses: number }[];
    const swap = (assignmentId: string, horseId: string, token = m.token) => post(`/schedule/${ride}/horses/${assignmentId}/replace`, token, { horseId });
    return { m, ride, sick, other, spare, places, makeSick, upcoming, swap };
  }

  test('a sick horse stops giving a place at once, and is listed with the rides it is down for', async () => {
    const w = await setUp();
    assert.equal(await w.places(), 2);
    assert.equal((await w.makeSick()).status, 201);
    assert.equal(await w.places(), 1);
    const list = await w.upcoming();
    assert.deepEqual([list.length, list[0]!.occurrenceId, list[0]!.otherHorses], [1, w.ride, 1]);
    assert.deepEqual([...(list[0] as unknown as { horseIds: string[] }).horseIds].sort(), [w.sick, w.other].sort());
    const me = await customer();
    assert.equal((await api('GET', `/horses/${w.sick}/upcoming`, { token: me.token })).status, 403);
  });

  test('with every horse sick nobody new can be booked', async () => {
    const w = await setUp();
    for (const id of [w.sick, w.other]) await post(`/horses/${id}/status`, w.m.token, { status: 'resting', reason: 'Tired' });
    assert.equal(await w.places(), 0);
    const r = await post('/bookings', w.m.token, { occurrenceId: w.ride, riderId: await readyRider(), payWith: 'office' });
    assert.equal(r.body.status, 'waitlisted', r.text);
  });

  test('replacing swaps the horse and gives the place back; a horse that cannot be used leaves the old one', async () => {
    const w = await setUp();
    await w.makeSick();
    const [row] = await w.upcoming();
    const refused = await w.swap(row!.assignmentId, w.other);
    assert.ok([409, 422].includes(refused.status), refused.text);
    assert.equal((await w.upcoming()).length, 1, 'nothing changed');
    const me = await customer();
    assert.equal((await w.swap(row!.assignmentId, w.spare, me.token)).status, 403);
    const ok = await w.swap(row!.assignmentId, w.spare);
    assert.equal(ok.status, 201, ok.text);
    assert.equal(await w.places(), 2);
    assert.equal((await w.upcoming()).length, 0);
    assert.equal((await w.swap(row!.assignmentId, w.spare)).status, 404);
  });
});

describe('lists offer only what is free', () => {
  const at = Date.UTC(2027, 0, 4, 6) + Math.floor(Math.random() * 400) * 7 * 24 * HOUR;

  test('a horse already on the session is not suggested, and asking for it says so plainly', async () => {
    // A branch of its own, so the other horses of the shared test branch do not crowd the list.
    const branch = await makeBranch();
    const m = await staff('manager', [branch]);
    const arenaId = await makeArena(branch);
    const horse = (await post('/horses', m.token, { branchId: branch, name: `Once ${Date.now()}`, suitableLevels: ['beginner'] })).body.id as string;
    const klass = await makeClass({ startsAt: at, branchId: branch, arenaId });
    const suggest = async () => (await api('GET', `/schedule/${klass}/horses/suggestions`, { token: m.token })).body.suitable.map((h: { id: string }) => h.id) as string[];
    assert.ok((await suggest()).includes(horse));
    assert.equal((await post(`/schedule/${klass}/horses`, m.token, { horseId: horse })).status, 201);
    assert.ok(!(await suggest()).includes(horse));
    const again = await post(`/schedule/${klass}/horses`, m.token, { horseId: horse });
    assert.equal(again.body.problems[0].code, 'HORSE_BUSY', again.text);
    assert.match(again.body.problems[0].message, /already on this session/);
  });

  test('a busy coach and arena are marked with the reason; the session being changed does not count against itself', async () => {
    const m = await staff('manager');
    const coach = await staff('coach');
    const spare = await staff('coach');
    const klass = await makeClass({ startsAt: at + 24 * HOUR, coachId: coach.id });
    const arenaId = (await ctx.admin.query(`SELECT arena_id AS a FROM occurrences WHERE id = $1`, [klass])).rows[0].a as string;
    const ask = async (extra = '') => (await api('GET', `/schedule/availability?branchId=${BRANCH}&startsAt=${new Date(at + 24 * HOUR).toISOString()}&format=group${extra}`, { token: m.token })).body;
    const find = (list: { id: string; free: boolean; reasons: string[] }[], id: string) => list.find((x) => x.id === id)!;
    const now = await ask();
    assert.equal(find(now.coaches, coach.id).free, false);
    assert.match(find(now.coaches, coach.id).reasons[0]!, /Test class/);
    assert.equal(find(now.coaches, spare.id).free, true);
    assert.equal(find(now.arenas, arenaId).free, false);
    const mine = await ask(`&excludeId=${klass}`);
    assert.deepEqual([find(mine.coaches, coach.id).free, find(mine.arenas, arenaId).free], [true, true]);
    assert.equal((await api('GET', `/schedule/availability?branchId=${BRANCH}&startsAt=${new Date(at).toISOString()}`, { token: (await customer()).token })).status, 403);
  });
});

describe('sign-in codes', () => {
  test('a code works for ten minutes, and asking again after a minute makes a new one', async () => {
    const me = await customer();
    const email = (await ctx.admin.query(`SELECT email FROM accounts WHERE id = $1`, [me.id])).rows[0].email as string;
    const row = async () => (await ctx.admin.query(`SELECT code_hash AS hash, extract(epoch FROM expires_at - created_at)::int AS life FROM password_resets WHERE account_id = $1`, [me.id])).rows[0] as { hash: string; life: number };
    assert.equal((await api('POST', '/auth/forgot', { body: { identifier: email } })).status, 200);
    const first = await row();
    assert.equal(first.life, 600);
    await api('POST', '/auth/forgot', { body: { identifier: email } });
    assert.equal((await row()).hash, first.hash, 'not within the same minute');
    await ctx.admin.query(`UPDATE password_resets SET created_at = now() - interval '2 minutes' WHERE account_id = $1`, [me.id]);
    await api('POST', '/auth/forgot', { body: { identifier: email } });
    assert.notEqual((await row()).hash, first.hash);
  });
});

describe('what each role may do', () => {
  test('the permission list matches the server: everything left out of it is refused', async () => {
    const all = new Set<string>();
    const lists = new Map<string, { token: string; can: Set<string> }>();
    for (const role of ['owner', 'manager', 'reception', 'coach', 'stable_hand', 'scheduler', 'finance', 'auditor']) {
      const s = await staff(role);
      const r = await api('GET', '/auth/permissions', { token: s.token });
      assert.equal(r.status, 200, role);
      lists.set(role, { token: s.token, can: new Set(r.body.can as string[]) });
      for (const k of r.body.can as string[]) all.add(k);
    }
    lists.set('customer', { token: (await customer()).token, can: new Set() });
    lists.get('customer')!.can = new Set((await api('GET', '/auth/permissions', { token: lists.get('customer')!.token })).body.can as string[]);
    for (const k of lists.get('customer')!.can) all.add(k);

    const has = (role: string, k: string) => lists.get(role)!.can.has(k);
    assert.deepEqual([has('coach', 'POST /schedule'), has('reception', 'POST /schedule'), has('scheduler', 'POST /riders'), has('reception', 'POST /riders')], [false, true, false, true]);
    assert.deepEqual([has('finance', 'POST /adjustments/:/approve'), has('auditor', 'GET /riders'), has('auditor', 'POST /riders'), has('manager', 'PATCH /organisation'), has('owner', 'PATCH /organisation')], [true, true, false, true, true]);

    let refused = 0;
    for (const [role, { token, can }] of lists) {
      for (const key of all) {
        if (can.has(key)) continue; // only what must be refused is sent, so nothing is ever changed
        const [method, path] = key.split(' ') as [string, string];
        const r = await api(method, path.replaceAll(':', '00000000-0000-4000-8000-000000000000'), { token, ...(method === 'GET' ? {} : { body: {} }) });
        assert.equal(r.status, 403, `${role} ${key}: ${r.text}`);
        refused += 1;
      }
    }
    assert.ok(refused > 100, `${refused} refusals checked`);
  });
});

describe('arenas: levels, hours and removal', () => {
  const at = Date.UTC(2027, 0, 4, 6) + Math.floor(Math.random() * 400) * 7 * 24 * HOUR;
  const make = async (token: string, more: object = {}) => (await post('/arenas', token, { branchId: BRANCH, name: `Level ${Date.now()}-${Math.random()}`, maxCapacity: 6, supportedLevels: ['advanced'], ...more })).body.id as string;

  test('a session of another level is refused unless a manager overrides, and the arena is not offered', async () => {
    const m = await staff('manager');
    const coach = await staff('coach');
    const arenaId = await make(m.token);
    const body = { branchId: BRANCH, title: 'Wrong level', arenaId, coachId: coach.id, format: 'group', minLevel: 'beginner', capacity: 2, startsAt: new Date(at).toISOString(), endsAt: new Date(at + HOUR).toISOString() };
    const r = await post('/schedule', m.token, body);
    assert.equal(r.status, 422, r.text);
    assert.ok(r.body.problems.some((p: { code: string }) => p.code === 'ARENA_LEVEL'), r.text);
    const found = (await api('GET', `/schedule/availability?branchId=${BRANCH}&startsAt=${body.startsAt}&minLevel=beginner`, { token: m.token })).body.arenas.find((a: { id: string }) => a.id === arenaId);
    assert.equal(found.free, false);
    assert.match(found.reasons.join(' '), /Not for beginner riders/);
    assert.equal((await post('/schedule', m.token, { ...body, override: { reason: 'Agreed with the parents' } })).status, 201);
  });

  test('an arena with sessions ahead cannot be removed or lose their level; an unused one disappears', async () => {
    const m = await staff('manager');
    const used = await make(m.token);
    await makeClass({ startsAt: at + 48 * HOUR, arenaId: used });
    await ctx.admin.query(`UPDATE occurrences SET min_level = 'advanced' WHERE arena_id = $1`, [used]);
    assert.equal((await api('DELETE', `/arenas/${used}`, { token: m.token })).status, 409);
    assert.equal((await api('PATCH', `/arenas/${used}`, { token: m.token, body: { supportedLevels: ['beginner'] } })).status, 409);
    const spare = await make(m.token, { hours: [{ from: '06:00', to: '22:00' }] });
    const reception = await staff('reception');
    assert.equal((await api('DELETE', `/arenas/${spare}`, { token: reception.token })).status, 403);
    const gone = await api('DELETE', `/arenas/${spare}`, { token: m.token });
    assert.equal(gone.status, 200, gone.text);
    const list = (await api('GET', `/arenas?branchId=${BRANCH}`, { token: m.token })).body.arenas as { id: string }[];
    assert.ok(!list.some((a) => a.id === spare));
    assert.equal((await api('DELETE', `/arenas/${spare}`, { token: m.token })).status, 404);
  });
});

describe('an email the club does not know, where only the club adds customers', () => {
  test('is refused at sign-in and when asking for a code; a known one with no password is told what to do', async () => {
    ctx.app.get(APP_CONFIG).auth.customerSelfService = false;
    try {
      const unknown = `nobody-${Date.now()}@example.test`;
      for (const r of [await api('POST', '/auth/login', { body: { identifier: unknown, password: 'whatever-password' } }), await api('POST', '/auth/forgot', { body: { identifier: unknown } })]) {
        assert.ok([401, 404].includes(r.status), r.text);
        assert.equal(r.body.problems[0].code, 'EMAIL_NOT_REGISTERED', r.text);
      }
      const known = `added-${Date.now()}@example.test`;
      const m = await staff('reception');
      const rider = await post('/riders', m.token, { branchId: BRANCH, fullName: `Added ${Date.now()}`, dateOfBirth: '1990-01-01', email: known, phone: '+966500000077' });
      assert.equal(rider.status, 201, rider.text);
      const first = await api('POST', '/auth/login', { body: { identifier: known, password: 'whatever-password' } });
      assert.equal(first.body.problems[0].code, 'NO_PASSWORD_YET', first.text);
      assert.equal((await api('POST', '/auth/forgot', { body: { identifier: known } })).status, 200);
    } finally {
      ctx.app.get(APP_CONFIG).auth.customerSelfService = true;
    }
  });
});

describe('horse levels', () => {
  test('a horse takes its level’s riders and limits, keeps its own where they differ, and follows later changes', async () => {
    // A branch of its own: saving a level rewrites every horse of that level in the branch, and other test files use the shared one.
    const branch = await makeBranch();
    const m = await staff('manager', [branch]);
    const put = (body: object, token = m.token) => api('PUT', '/horse-levels/advanced', { token, body: { branchId: branch, ...body } });
    const first = await put({ riderLevels: ['advanced', 'intermediate'], maxRiderWeightKg: 100, minRiderAge: 14, maxSessionsPerDay: 2 });
    assert.equal(first.status, 200, first.text);
    assert.equal((await put({ riderLevels: ['advanced'] }, (await staff('reception', [branch])).token)).status, 403);
    const made = await post('/horses', m.token, { branchId: branch, name: `Level horse ${Date.now()}`, level: 'advanced', maxRiderWeightKg: 70 });
    assert.equal(made.status, 201, made.text);
    const read = async () => (await api('GET', `/horses/${made.body.id}`, { token: m.token })).body;
    let h = await read();
    assert.deepEqual([[...h.suitableLevels].sort(), h.maxRiderWeightKg, h.minRiderAge, h.maxSessionsPerDay], [['advanced', 'intermediate'], 70, 14, 2]);
    await put({ riderLevels: ['advanced'], maxRiderWeightKg: 95, minRiderAge: 12 });
    h = await read();
    assert.deepEqual([h.suitableLevels, h.maxRiderWeightKg, h.minRiderAge, h.maxSessionsPerDay], [['advanced'], 70, 12, null]);
    // clearing its own limit takes the level's again
    await api('PATCH', `/horses/${made.body.id}`, { token: m.token, body: { maxRiderWeightKg: null } });
    assert.equal((await read()).maxRiderWeightKg, 95);
    assert.equal((await post('/horses', m.token, { branchId: branch, name: `No level ${Date.now()}` })).status, 400);
  });
});

describe('ride rules', () => {
  test('the two rules are ticked on the type and can be changed', async () => {
    const m = await staff('manager');
    const made = await post('/ride-types', m.token, { branchId: BRANCH, name: `Kind ${Date.now()}`, anyArena: true, trial: true, priceMinor: 0, durationMinutes: 30 });
    assert.equal(made.status, 201, made.text);
    const read = async () => (await api('GET', `/ride-types/${made.body.id}`, { token: m.token })).body;
    let t = await read();
    assert.deepEqual([t.anyArena, t.trial], [true, true]);
    const changed = await api('PATCH', `/ride-types/${made.body.id}`, { token: m.token, body: { anyArena: false, trial: false } });
    assert.equal(changed.status, 200, changed.text);
    t = await read();
    assert.deepEqual([t.anyArena, t.trial], [false, false]);
  });
});
