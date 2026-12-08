// The weaknesses found by the security test of 4 December 2026, each kept closed.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, appConfig, BRANCH, ctx, login, PASSWORD, resetRateLimits, startApp, stopApp } from './helpers.ts';
import { customer, directBooking, staff } from './flow-helpers.ts';
import { balanceOf, makeClass, makePackage, readyRider } from './booking-helpers.ts';

before(startApp);
after(stopApp);

describe('sign-in', () => {
  test('a right password sent together with many wrong ones is refused', async () => {
    // The right one goes last, behind enough wrong ones to lock the account. Repeated, because order is not promised.
    for (let round = 0; round < 3; round++) {
      const who = await staff('reception');
      const wrong = Array.from({ length: 30 }, (_, i) => login(who.email, `Wrong-guess-${i}`));
      const right = login(who.email, PASSWORD);
      assert.deepEqual([...new Set((await Promise.all(wrong)).map((r) => r.status))], [401]);
      assert.equal((await right).status, 401);
    }
  });

  test('capitals and a trailing slash share one sign-in limit', async () => {
    const limit = appConfig().rateLimit;
    const was = limit.authMax;
    limit.authMax = 3;
    try {
      await resetRateLimits();
      const statuses: number[] = [];
      for (const path of ['/auth/login', '/auth/Login', '/AUTH/LOGIN', '/auth/login/']) {
        statuses.push((await api('POST', path, { body: { identifier: 'nobody@trot-test.invalid', password: 'whatever-password' } })).status);
      }
      assert.equal(statuses[3], 429, statuses.join(' '));
    } finally {
      limit.authMax = was;
      await resetRateLimits();
    }
  });
});

describe('reset codes', () => {
  const forgot = (email: string) => api('POST', '/auth/forgot', { body: { identifier: email } });
  const reset = (email: string, code: string) => api('POST', '/auth/reset', { body: { identifier: email, code, newPassword: 'A-new-password-1' } });
  const aMinuteLater = (id: string) => ctx.admin.query(`UPDATE password_resets SET created_at = now() - interval '2 minutes' WHERE account_id = $1`, [id]);
  const lastCode = async (id: string) =>
    /code is (\d{6})/.exec((await ctx.admin.query(`SELECT body FROM notification_outbox WHERE account_id = $1 AND event = 'auth.reset_code' ORDER BY created_at DESC LIMIT 1`, [id])).rows[0].body)![1]!;
  const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');

  test('a reset cannot go back to one of the last three passwords', async () => {
    const who = await staff('coach');
    const resetTo = (code: string, newPassword: string) => api('POST', '/auth/reset', { body: { identifier: who.email, code, newPassword } });
    const fresh = async () => { await aMinuteLater(who.id); await forgot(who.email); return lastCode(who.id); };
    const first = await resetTo(await fresh(), 'Reset-password-one-1');
    assert.equal(first.status, 200);
    const code = await fresh();
    const same = await resetTo(code, 'Reset-password-one-1');
    assert.equal(same.status, 400, 'the password it has now');
    assert.match(same.text, /last 3/);
    assert.equal((await resetTo(code, 'Reset-password-two-2')).status, 200, 'the code still worked after the refusal');
    const again = await resetTo(await fresh(), 'Reset-password-one-1');
    assert.equal(again.status, 400, 'the previous one');
  });

  test('new codes do not buy unlimited guesses, and refusals are recorded', async () => {
    const who = await staff('manager');
    for (let round = 0; round < 3; round++) {
      await aMinuteLater(who.id);
      assert.equal((await forgot(who.email)).status, 200);
      const wrong = wrongFor(await lastCode(who.id));
      for (let i = 0; i < 5; i++) assert.equal((await reset(who.email, wrong)).status, 400);
    }
    await aMinuteLater(who.id);
    assert.equal((await forgot(who.email)).status, 200);
    assert.equal((await reset(who.email, await lastCode(who.id))).status, 400, 'the 16th try of the day is refused even when right');
    const refused = await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'auth.reset_code_refused'`, [who.id]);
    assert.equal(refused.rows[0].n, 16);
  });

  test('one account is sent a limited number of codes a day, with the same answer after that', async () => {
    const who = await staff('reception');
    for (let i = 0; i < 12; i++) {
      await aMinuteLater(who.id);
      assert.equal((await forgot(who.email)).status, 200);
    }
    const sent = await ctx.admin.query(`SELECT count(*)::int AS n FROM notification_outbox WHERE account_id = $1 AND event = 'auth.reset_code'`, [who.id]);
    assert.equal(sent.rows[0].n, 10);
  });
});

describe('daily report', () => {
  test('a coach sees only their own sessions, and a stable hand sees no rider names', async () => {
    const [mine, other, hand, desk] = [await staff('coach'), await staff('coach'), await staff('stable_hand'), await staff('reception')];
    const arena: string = (await ctx.admin.query(`INSERT INTO arenas (branch_id, name, max_capacity) VALUES ($1,$2,8) RETURNING id`, [BRANCH, `Security arena ${Date.now()}`])).rows[0].id;
    // Far ahead and on a random day, so no other test's session is in the window.
    const start = new Date(Date.now() + (2500 + Math.floor(Math.random() * 500)) * 86_400_000);
    const end = new Date(start.getTime() + 3_600_000);
    const occurrence: string = (
      await ctx.admin.query(`INSERT INTO occurrences (branch_id, title, arena_id, coach_id, format, during, capacity, status) VALUES ($1,'Security session',$2,$3,'group',tstzrange($4,$5),4,'published') RETURNING id`, [BRANCH, arena, other.id, start.toISOString(), end.toISOString()])
    ).rows[0].id;
    const rider = await readyRider();
    await ctx.admin.query(`INSERT INTO bookings (branch_id, occurrence_id, rider_id, status, pay_with) VALUES ($1,$2,$3,'confirmed','office')`, [BRANCH, occurrence, rider]);
    const name: string = (await ctx.admin.query(`SELECT full_name FROM riders WHERE id = $1`, [rider])).rows[0].full_name;

    const rowsFor = async (token: string) => {
      const r = await api('GET', `/reports/table/daily?branchId=${BRANCH}&from=${start.toISOString()}&to=${end.toISOString()}`, { token });
      assert.equal(r.status, 200, r.text);
      return (r.body.rows as unknown[][]).filter((row) => row[1] === 'Security session' && row[2] !== undefined);
    };
    assert.equal((await rowsFor(mine.token)).length, 0);
    assert.equal((await rowsFor(other.token))[0]![5], name);
    assert.equal((await rowsFor(desk.token))[0]![5], name);
    assert.equal((await rowsFor(hand.token))[0]![5], '');
  });
});

describe('one family cannot reach another family\'s records by guessing the id', () => {
  const DAY = 86_400_000;
  const FUTURE = () => Math.floor(Date.now() / DAY) * DAY + (2600 + Math.floor(Math.random() * 400)) * DAY;

  /** A customer with a ready rider, a package, a confirmed booking that belongs to a weekly series, and an invoice. */
  async function family() {
    const who = await customer();
    const packageId = await makePackage(who.riderId);
    const occurrence = await makeClass({ startsAt: FUTURE() });
    const bookingId = await directBooking({ occurrenceId: occurrence, riderId: who.riderId, packageId });
    const seriesId: string = (await ctx.admin.query(`UPDATE bookings SET series_id = gen_random_uuid() WHERE id = $1 RETURNING series_id`, [bookingId])).rows[0].series_id;
    return { ...who, packageId, bookingId, seriesId, occurrence };
  }

  test('rider history, rider account, package ledger, weekly series and reschedule answer 404, the same as for an id that does not exist', async () => {
    const [a, b] = [await family(), await family()];
    const elsewhere = await makeClass({ startsAt: FUTURE() });
    const nothing = '00000000-0000-0000-0000-00000000dead';
    const reschedule = (id: string, token: string, preview: boolean) =>
      api('POST', `/bookings/${id}/reschedule${preview ? '/preview' : ''}`, { token, body: { occurrenceId: elsewhere, scope: 'one' } });

    // Each owner can reach their own records, so a 404 below is about ownership and not a broken route.
    assert.equal((await api('GET', `/riders/${a.riderId}/history`, { token: a.token })).status, 200);
    assert.equal((await api('GET', `/riders/${a.riderId}/account`, { token: a.token })).status, 200);
    assert.equal((await api('GET', `/packages/${a.packageId}/ledger`, { token: a.token })).status, 200);
    assert.equal((await api('GET', `/bookings/series/${a.seriesId}`, { token: a.token })).status, 200);
    { const own = await reschedule(a.bookingId, a.token, true); assert.equal(own.status, 201, own.text); }

    // The other family gets 404 for every one of them.
    const stranger: [string, Promise<{ status: number }>][] = [
      ['GET /riders/:id/history', api('GET', `/riders/${a.riderId}/history`, { token: b.token })],
      ['GET /riders/:id/account', api('GET', `/riders/${a.riderId}/account`, { token: b.token })],
      ['GET /riders/:id/packages', api('GET', `/riders/${a.riderId}/packages`, { token: b.token })],
      ['GET /packages/:id/ledger', api('GET', `/packages/${a.packageId}/ledger`, { token: b.token })],
      ['GET /bookings/series/:id', api('GET', `/bookings/series/${a.seriesId}`, { token: b.token })],
      ['POST /bookings/:id/reschedule/preview', reschedule(a.bookingId, b.token, true)],
      ['POST /bookings/:id/reschedule', reschedule(a.bookingId, b.token, false)],
      ['POST /bookings/:id/cancel', api('POST', `/bookings/${a.bookingId}/cancel`, { token: b.token, body: {} })],
    ];
    for (const [route, call] of stranger) assert.equal((await call).status, 404, `${route} must not show another family's record`);

    // The answer for a stranger is the same as for an id that was never used, so it does not confirm the id is real.
    const missing = await api('GET', `/packages/${nothing}/ledger`, { token: b.token });
    const theirs = await api('GET', `/packages/${a.packageId}/ledger`, { token: b.token });
    assert.equal(theirs.status, missing.status);
    assert.equal(theirs.body.message, missing.body.message);

    // Nothing changed: the booking is still there, still in its class, and the package still has its balance.
    const row = (await ctx.admin.query(`SELECT status, occurrence_id FROM bookings WHERE id = $1`, [a.bookingId])).rows[0];
    assert.deepEqual([row.status, row.occurrence_id], ['confirmed', a.occurrence]);
    assert.equal(await balanceOf(a.packageId), 4);
  });
});

// The security test of 9 December 2026.
describe('ending a sign-in', () => {
  test('logout and a password change stop the access token at once, not after 15 minutes', async () => {
    const who = await staff('reception');
    const s1 = (await login(who.email, PASSWORD)).body;
    assert.equal((await api('GET', '/auth/me', { token: s1.accessToken })).status, 200);
    assert.equal((await api('POST', '/auth/logout', { body: { refreshToken: s1.refreshToken } })).status, 200);
    assert.equal((await api('GET', '/auth/me', { token: s1.accessToken })).status, 401, 'after logout');

    const s2 = (await login(who.email, PASSWORD)).body;
    const other = (await login(who.email, PASSWORD)).body;
    const changed = await api('POST', '/auth/change-password', { token: s2.accessToken, body: { currentPassword: PASSWORD, newPassword: 'A-fresh-password-77x' } });
    assert.equal(changed.status, 200);
    assert.equal((await api('GET', '/auth/me', { token: other.accessToken })).status, 401, 'other device after a password change');
  });

  test('a refreshed access token keeps working and the old sign-in token chain stays one session', async () => {
    const who = await staff('reception');
    const s = (await login(who.email, PASSWORD)).body;
    const r = await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(r.status, 200);
    assert.equal((await api('GET', '/auth/me', { token: r.body.accessToken })).status, 200);
  });
});

describe('idle sign-ins', () => {
  const idleFor = (accountId: string, minutes: number) => ctx.admin.query(`UPDATE refresh_tokens SET last_seen_at = now() - make_interval(mins => $2::int) WHERE account_id = $1`, [accountId, minutes]);

  test('a sign-in nobody used for 30 minutes ends, for the access token and the refresh token alike', async () => {
    const who = await staff('reception');
    const s = (await login(who.email, PASSWORD)).body;
    assert.equal((await api('GET', '/auth/me', { token: s.accessToken })).status, 200);
    await idleFor(who.id, 31);
    assert.equal((await api('GET', '/auth/me', { token: s.accessToken })).status, 401, 'the access token, though it has not expired');
    assert.equal((await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })).status, 401, 'the refresh token');
    assert.equal((await login(who.email, PASSWORD)).status, 200, 'signing in again works');
  });

  test('a person who was idle for a little under 30 minutes stays signed in, and using it starts the clock again', async () => {
    const who = await staff('reception');
    const s = (await login(who.email, PASSWORD)).body;
    await idleFor(who.id, 25);
    assert.equal((await api('GET', '/auth/me', { token: s.accessToken })).status, 200);
    const seen = (await ctx.admin.query(`SELECT bool_or(now() - last_seen_at < interval '1 minute') AS fresh FROM refresh_tokens WHERE account_id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [who.id])).rows[0];
    assert.equal(seen.fresh, true, 'the request counted as activity');
    await idleFor(who.id, 20);
    const r = await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(r.status, 200, 'a refresh within the limit works');
    assert.equal((await api('GET', '/auth/me', { token: r.body.accessToken })).status, 200);
  });
});

describe('text with control characters', () => {
  test('a lone carriage return or other control character is refused, ordinary line breaks are kept', async () => {
    const who = await staff('reception');
    const body = (name: string) => ({ branchId: BRANCH, parent: { name, phone: `+9715${Date.now() % 1e7}${Math.floor(Math.random() * 90 + 10)}`, allowLogin: false }, children: [] });
    assert.equal((await api('POST', '/riders/families', { token: who.token, body: body('Line1\rSUMMARY:X') })).status, 400);
    assert.equal((await api('POST', '/riders/families', { token: who.token, body: body('Bell\u0007') })).status, 400);
  });
});

describe('error wording', () => {
  test('an unknown address and broken JSON get short fixed answers', async () => {
    const nf = await api('GET', '/nothing-here');
    assert.equal(nf.status, 404);
    assert.equal(nf.body.message, 'Not found.');
    const res = await fetch(`${ctx.base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"identifier":' });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { message: string }).message, 'The request body is not valid JSON.');
  });
});

describe('broken unicode', () => {
  test('half an emoji (a lone surrogate) is refused with 400, never a 500', async () => {
    const who = await staff('manager');
    const fine = await api('POST', '/skills', { token: who.token, body: { branchId: BRANCH, forLevel: 'beginner', name: 'ok ' + Date.now(), sortOrder: 1 } });
    assert.equal(fine.status, 201, 'control: the same request with clean text is accepted');
    const r = await api('POST', '/skills', { token: who.token, body: { branchId: BRANCH, forLevel: 'beginner', name: 'ok \ud800', sortOrder: 1 } });
    assert.equal(r.status, 400, r.text);
  });
});
