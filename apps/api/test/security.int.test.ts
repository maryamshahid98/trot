// The weaknesses found by the security test of 4 December 2026, each kept closed.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, appConfig, BRANCH, ctx, login, PASSWORD, resetRateLimits, startApp, stopApp } from './helpers.ts';
import { staff } from './flow-helpers.ts';
import { readyRider } from './booking-helpers.ts';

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
