// Fixes from the 2 December 2026 QA run, each pinned by a test: NUL characters, times without a time zone, easy passwords,
// class price, length and distance ahead, accent-blind search, and the message sent when an account locks.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { tooEasy } from '../src/common/schemas.ts';
import { api, at, BRANCH, ctx, login, makeAccount, makeArena, randomDay, startApp, stopApp, tokenFor } from './helpers.ts';
import type { Json } from './helpers.ts';
import { theCoach } from './booking-helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
let n = 0;
const uniq = (p: string) => `${p} ${Date.now()}-${n++}`;

describe('a NUL character is refused, never a server error', () => {
  test('in a body field, nested fields and a field name', async () => {
    const sara = await staff('reception');
    const manager = await staff('manager');
    for (const [path, token, body] of [
      ['/riders', sara.token, { fullName: 'A\u0000B', dateOfBirth: '1990-01-01', isWalkIn: true, phone: '+971500000123' }],
      ['/riders', sara.token, { fullName: 'Fine', dateOfBirth: '1990-01-01', isWalkIn: true, medicalNotes: 'x\u0000' }],
      ['/horses', manager.token, { name: 'Ha\u0000rse', suitableLevels: ['beginner'] }],
      ['/arenas', manager.token, { name: 'Are\u0000na', maxCapacity: 4 }],
      ['/riders', sara.token, { fullName: 'Nested', dateOfBirth: '1990-01-01', emergencyContact: { name: 'N\u0000', phone: '+971500000124' } }],
    ] as [string, string, Json][]) {
      const res = await post(path, token, body);
      assert.equal(res.status, 400, `${path} ${JSON.stringify(body).slice(0, 60)}`);
      assert.ok(res.body.problems.some((p: Json) => /not allowed/.test(p.message)), JSON.stringify(res.body));
    }
    const named = await api('POST', '/riders', { token: sara.token, rawBody: '{"fullName":"x","dateOfBirth":"1990-01-01","a\\u0000b":1}' });
    assert.equal(named.status, 400);
  });

  test('in a search, a sign-in and a password reset request', async () => {
    const manager = await staff('manager');
    for (const path of ['/riders?q=%00', '/horses?q=a%00b', '/accounts?q=%00', '/accounts/customers?q=a%00b']) assert.equal((await get(path, manager.token)).status, 400, path);
    assert.equal((await login('a\u0000b@x.test', 'x')).status, 400);
    assert.equal((await post('/auth/forgot', undefined, { identifier: 'a\u0000b@x.test' })).status, 400);
  });
});

describe('a time must say which time zone it means', () => {
  test('a class time with no zone is refused, with a zone it is accepted', async () => {
    const manager = await staff('manager');
    const d = randomDay();
    const base = { branchId: BRANCH, title: uniq('Zone'), arenaId: await makeArena(), coachId: await theCoach(), format: 'group', capacity: 4, priceMinor: 100 };
    const naive = await post('/schedule', manager.token, { ...base, startsAt: new Date(d + 9 * 3_600_000).toISOString().slice(0, 19), endsAt: new Date(d + 10 * 3_600_000).toISOString().slice(0, 19) });
    assert.equal(naive.status, 400);
    assert.ok(naive.body.problems.some((p: Json) => p.field === 'startsAt' && /time zone/.test(p.message)), JSON.stringify(naive.body));
    assert.equal((await post('/schedule', manager.token, { ...base, startsAt: at(d, 9), endsAt: at(d, 10) })).status, 201);
    const plusFour = await post('/schedule', manager.token, { ...base, title: uniq('Zone4'), arenaId: await makeArena(), coachId: (await makeAccount({ role: 'coach' })).id, startsAt: new Date(d + 5 * 3_600_000).toISOString().replace('Z', '+00:00'), endsAt: new Date(d + 6 * 3_600_000).toISOString().replace('Z', '+00:00') });
    assert.equal(plusFour.status, 201, JSON.stringify(plusFour.body));
  });
  test('report ranges and other date-times follow the same rule', async () => {
    const manager = await staff('manager');
    assert.equal((await get('/reports/revenue?from=2026-12-01T00:00:00&to=2026-12-02T00:00:00', manager.token)).status, 400);
    assert.equal((await get('/reports/revenue?from=Dec%201%202026&to=Dec%202%202026', manager.token)).status, 400);
    assert.equal((await get('/reports/revenue?from=2026-12-01T00:00:00%2B04:00&to=2026-12-02T00:00:00%2B04:00', manager.token)).status, 200);
  });
});

describe('easy passwords are refused', () => {
  test('the rule itself', () => {
    for (const p of ['password1234', 'Password1234', '1234567890', '0987654321', 'aaaaaaaaaaaa', 'abababababab', 'abcdefghijkl', 'qwertyuiop', 'Welcome-2026!', 'iloveyou123', 'letmein12345', 'trot123456']) assert.equal(tooEasy(p), true, p);
    for (const p of ['Correct-horse-9', 'Quiet-Meadow-4821', 'Qa-Staff-Pass-1!', 'blue-Kettle-77-river', 'x9#Lm2$Qa8vT']) assert.equal(tooEasy(p), false, p);
  });
  test('an account cannot be created, reset or changed to one', async () => {
    const manager = await staff('manager');
    const mk = (password: string) => post('/accounts', manager.token, { fullName: 'Pw QA', email: `pw${Date.now()}${n++}@trot-test.invalid`, role: 'reception', branchIds: [BRANCH], password });
    for (const pw of ['password1234', '1234567890', 'aaaaaaaaaaaa']) {
      const res = await mk(pw);
      assert.equal(res.status, 400, pw);
      assert.ok(res.body.problems.some((p: Json) => p.field === 'password' && /too easy/.test(p.message)), JSON.stringify(res.body));
    }
    const ok = await mk('blue-Kettle-77-river');
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await post(`/accounts/${ok.body.id}/reset-password`, manager.token, { newPassword: 'password1234' })).status, 400);
    const me = await makeAccount({ role: 'reception' });
    const tok = await tokenFor(me);
    assert.equal((await post('/auth/change-password', tok, { currentPassword: 'Correct-horse-9', newPassword: 'qwertyuiop12' })).status, 400);
  });
});

describe('class price, length and distance ahead', () => {
  test('price is capped when a class is created, as when it is edited', async () => {
    const manager = await staff('manager');
    const mk = async (priceMinor: number) => {
      const d = randomDay();
      return post('/schedule', manager.token, { branchId: BRANCH, title: uniq('Price'), arenaId: await makeArena(), coachId: await theCoach(), format: 'group', capacity: 4, priceMinor, startsAt: at(d, 9), endsAt: at(d, 10) });
    };
    assert.equal((await mk(10_000_000)).status, 201);
    assert.equal((await mk(10_000_001)).status, 400);
    assert.equal((await mk(2_147_483_648)).status, 400, 'above 2^31 was a server error');
    assert.equal((await mk(99_999_999_999_999)).status, 400);
    assert.equal((await mk(-1)).status, 400);
  });
  test('a class is 5 minutes to 24 hours long and at most 10 years ahead', async () => {
    const manager = await staff('manager');
    const mk = async (startsAt: string, endsAt: string) => post('/schedule', manager.token, { branchId: BRANCH, title: uniq('Len'), arenaId: await makeArena(), coachId: (await makeAccount({ role: 'coach' })).id, format: 'group', capacity: 4, priceMinor: 0, startsAt, endsAt });
    const d = randomDay();
    const short = await mk(at(d, 9), at(d, 9.0 + 4 / 60));
    assert.equal(short.status, 422);
    assert.ok(short.body.problems.some((p: Json) => p.code === 'BAD_TIME' && /at least 5 minutes/.test(p.message)), JSON.stringify(short.body));
    assert.equal((await mk(at(d, 9), at(d, 9 + 5 / 60))).status, 201, 'exactly 5 minutes');
    const long = await mk(at(d + 86_400_000, 8), at(d + 2 * 86_400_000, 9));
    assert.equal(long.status, 422);
    assert.ok(long.body.problems.some((p: Json) => /24 hours/.test(p.message)), JSON.stringify(long.body));
    assert.equal((await mk(at(d + 5 * 86_400_000, 0), at(d + 6 * 86_400_000, 0))).status, 201, 'exactly 24 hours');
    const far = await mk('2100-01-01T09:00:00Z', '2100-01-01T10:00:00Z');
    assert.equal(far.status, 422);
    assert.ok(far.body.problems.some((p: Json) => p.code === 'TOO_FAR_AHEAD'), JSON.stringify(far.body));
    const override = await post('/schedule', manager.token, { branchId: BRANCH, title: uniq('Far'), arenaId: await makeArena(), coachId: await theCoach(), format: 'group', capacity: 4, startsAt: '2100-01-01T09:00:00Z', endsAt: '2100-01-01T10:00:00Z', override: { reason: 'please' } });
    assert.equal(override.status, 422, 'no override for a safety-style hard limit');
  });
});

describe('names are searched without regard to accents', () => {
  test('riders, horses and accounts', async () => {
    const manager = await staff('manager');
    const tag = `${Date.now()}`.slice(-6);
    const rider = await post('/riders', manager.token, { fullName: `José Muñoz ${tag}`, dateOfBirth: '1990-01-01', isWalkIn: true, phone: `+9715${tag}01` });
    assert.equal(rider.status, 201, JSON.stringify(rider.body));
    const ids = async (q: string) => ((await get(`/riders?q=${encodeURIComponent(q)}`, manager.token)).body.riders as Json[]).map((r) => r.id);
    for (const q of [`jose munoz ${tag}`, `JOSÉ MUÑOZ ${tag}`, `José Munoz ${tag}`, `jose muñoz ${tag}`]) assert.ok((await ids(q)).includes(rider.body.id), q);
    const horse = await post('/horses', manager.token, { name: `Müller ${tag}`, suitableLevels: ['beginner'] });
    assert.equal(horse.status, 201);
    const found = (await get(`/horses?q=muller%20${tag}`, manager.token)).body.horses as Json[];
    assert.ok(found.some((h) => h.id === horse.body.id));
    const acct = await post('/accounts', manager.token, { fullName: `Zoë ${tag}`, email: `zoe${tag}@trot-test.invalid`, role: 'reception', branchIds: [BRANCH], password: 'blue-Kettle-77-river' });
    assert.equal(acct.status, 201);
    assert.ok(((await get(`/accounts?q=zoe%20${tag}`, manager.token)).body.accounts as Json[]).some((a) => a.id === acct.body.id));
    assert.equal((await ids('%')).includes(rider.body.id), false, 'a percent sign is a character, not a wildcard');
  });
});

describe('the owner of an account is told when it locks', () => {
  test('five wrong passwords queue one message; the sign-in answer does not change', async () => {
    const acct = await makeAccount({ role: 'coach' });
    const answers = [];
    for (let i = 0; i < 7; i++) answers.push(await login(acct.email, 'Wrong-password-1'));
    assert.ok(answers.every((a) => a.status === 401 && a.body.message === 'Invalid credentials.'), 'the sign-in screen still says the same thing for every failure');
    const sent = (await ctx.admin.query(`SELECT event, channel, subject, body FROM notification_outbox WHERE account_id = $1 AND event = 'auth.account_locked'`, [acct.id])).rows;
    assert.equal(sent.length, 1, 'one message for one lock, not one for every wrong guess');
    assert.equal(sent[0].channel, 'email');
    assert.match(sent[0].subject, /locked/);
    assert.match(sent[0].body, /minutes/);
    const unknown = await login('nobody.here@trot-test.invalid', 'Wrong-password-1');
    assert.equal(unknown.status, 401);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int n FROM notification_outbox WHERE to_address = 'nobody.here@trot-test.invalid'`)).rows[0].n, 0, 'nothing is sent for an address that is not an account');
  });
});
