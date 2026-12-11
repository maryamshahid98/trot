import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, login, makeAccount, makeBranch, PASSWORD, randomDay, startApp, stopApp } from './helpers.ts';
import { codes, HOUR, makeClass, readyRider } from './booking-helpers.ts';
import { auditActions, customer, directBooking, post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

const get = (path: string, token?: string) => api('GET', path, { token });
const patch = (path: string, token: string | undefined, body: unknown) => api('PATCH', path, { token, body });
const put = (path: string, token: string | undefined, body: unknown) => api('PUT', path, { token, body });
let n = 0;
const email = () => `new${Date.now()}${n++}@trot-test.invalid`;
const phone = () => `+9665${String(Date.now()).slice(-6)}${String(n++).padStart(2, '0')}`.slice(0, 14);
const NEW_PW = 'Fresh-pass-77';
const body = (o: Record<string, unknown> = {}) => ({ fullName: 'New Person', email: email(), role: 'coach', branchIds: [BRANCH], password: NEW_PW, ...o });
const row = async (id: string) => (await ctx.admin.query(`SELECT * FROM accounts WHERE id = $1`, [id])).rows[0];
const branchesOf = async (id: string): Promise<string[]> => (await ctx.admin.query(`SELECT branch_id FROM account_branches WHERE account_id = $1 ORDER BY 1`, [id])).rows.map((r) => r.branch_id);

describe('who may manage accounts', () => {
  test('no token is refused, and only managers and owners may use these routes', async () => {
    const target = await makeAccount({ role: 'coach' });
    for (const [method, path] of [['GET', '/accounts'], ['POST', '/accounts'], ['GET', `/accounts/${target.id}`], ['PATCH', `/accounts/${target.id}`], ['POST', `/accounts/${target.id}/role`], ['POST', `/accounts/${target.id}/status`], ['POST', `/accounts/${target.id}/unlock`], ['POST', `/accounts/${target.id}/reset-password`], ['PUT', `/accounts/${target.id}/branches`]] as const) {
      assert.equal((await api(method, path)).status, 401, `${method} ${path}`);
      for (const role of ['customer', 'coach', 'stable_hand', 'reception']) assert.equal((await api(method, path, { token: (await staff(role)).token, body: {} })).status, 403, `${role} ${method} ${path}`);
    }
  });
});

describe('creating accounts', () => {
  test('a new staff member is emailed how to sign in, once, and never the password', async () => {
    const manager = await staff('manager');
    const b = body();
    const res = await post('/accounts', manager.token, b);
    assert.equal(res.status, 201);
    const sent = (await ctx.admin.query(`SELECT to_address AS "to", channel, body FROM notification_outbox WHERE account_id = $1 AND event = 'auth.staff_welcome'`, [res.body.id])).rows;
    assert.deepEqual(sent.map((m) => [m.to, m.channel]), [[b.email, 'email']]);
    assert.match(sent[0].body, /Role: Coach/);
    assert.match(sent[0].body, /password your manager gives you/);
    assert.match(sent[0].body, /Change password/);
    assert.ok(!sent[0].body.includes(NEW_PW));
    // A refused account sends nothing.
    assert.equal((await post('/accounts', manager.token, b)).status, 409);
    assert.equal((await ctx.admin.query(`SELECT 1 FROM notification_outbox WHERE to_address = $1 AND event = 'auth.staff_welcome'`, [b.email])).rowCount, 1);
  });

  test('a manager creates a coach who can sign in at once; the password is never shown', async () => {
    const manager = await staff('manager');
    const b = body({ phone: phone() });
    const res = await post('/accounts', manager.token, b);
    assert.equal(res.status, 201);
    assert.equal((await login(b.email, NEW_PW)).status, 200);
    const got = await get(`/accounts/${res.body.id}`, manager.token);
    assert.equal(got.status, 200);
    assert.equal(got.body.role, 'coach');
    assert.deepEqual(got.body.branchIds, [BRANCH]);
    assert.ok(!JSON.stringify(got.body).toLowerCase().includes('password'));
    assert.ok((await auditActions(res.body.id)).includes('account.create'));
    const detail = (await ctx.admin.query(`SELECT detail::text AS d FROM audit_log WHERE entity_id = $1 AND action = 'account.create'`, [res.body.id])).rows[0].d;
    assert.ok(!detail.includes(NEW_PW));
  });

  test('nobody can give a role as high as their own; only an owner makes managers; owners cannot be made here', async () => {
    const manager = await staff('manager');
    const owner = await staff('owner');
    const asManager = await post('/accounts', manager.token, body({ role: 'manager' }));
    assert.equal(asManager.status, 403);
    assert.ok(codes(asManager).includes('ROLE_TOO_HIGH'));
    assert.equal((await post('/accounts', manager.token, body({ role: 'owner' }))).status, 400);
    assert.equal((await post('/accounts', owner.token, body({ role: 'owner' }))).status, 400);
    assert.equal((await post('/accounts', owner.token, body({ role: 'manager' }))).status, 201);
    assert.equal((await post('/accounts', manager.token, body({ role: 'customer' }))).status, 400);
  });

  test('email and phone must be new, whatever the capital letters', async () => {
    const manager = await staff('manager');
    const takenPhone = phone();
    const first = body({ phone: takenPhone });
    assert.equal((await post('/accounts', manager.token, first)).status, 201);
    const sameEmail = await post('/accounts', manager.token, body({ email: first.email.toUpperCase() }));
    assert.equal(sameEmail.status, 409);
    assert.ok(codes(sameEmail).includes('EMAIL_TAKEN'));
    const samePhone = await post('/accounts', manager.token, body({ phone: takenPhone }));
    assert.equal(samePhone.status, 409);
    assert.ok(codes(samePhone).includes('PHONE_TAKEN'));
  });

  test('branches must be ones the manager works in', async () => {
    const manager = await staff('manager');
    const foreign = await makeBranch();
    assert.equal((await post('/accounts', manager.token, body({ branchIds: [foreign] }))).status, 403);
    assert.equal((await post('/accounts', manager.token, body({ branchIds: [BRANCH, foreign] }))).status, 403);
  });

  test('bad input is refused with 400', async () => {
    const manager = await staff('manager');
    for (const bad of [
      {}, body({ password: 'short' }), body({ email: 'nope' }), body({ phone: 'abc' }), body({ phone: '123' }), body({ branchIds: [] }), body({ branchIds: [BRANCH, BRANCH] }),
      body({ branchIds: ['x'] }), body({ role: 'wizard' }), body({ fullName: '' }), body({ fullName: 'x'.repeat(500) }), body({ locale: 'fr' }), body({ password: 'x'.repeat(500) }),
    ]) assert.equal((await post('/accounts', manager.token, bad)).status, 400, JSON.stringify(bad).slice(0, 90));
  });
});

describe('seeing accounts', () => {
  test('a manager sees people in their branches only, and customers too', async () => {
    const other = await makeBranch();
    const manager = await staff('manager');
    const outsider = await makeAccount({ role: 'coach', branchIds: [other] });
    const mine = await makeAccount({ role: 'coach' });
    const cust = await customer();
    // Every test file adds people to this branch, so the whole list is far longer than one page. Find each person by their own email.
    const find = async (who: { email: string }) => {
      const res = await get(`/accounts?q=${encodeURIComponent(who.email)}`, manager.token);
      assert.equal(res.status, 200);
      return res.body.accounts.map((a: Json) => a.id) as string[];
    };
    assert.deepEqual(await find(mine), [mine.id]);
    assert.deepEqual(await find(cust), [cust.id]);
    assert.deepEqual(await find(outsider), []);
    assert.equal((await get(`/accounts/${outsider.id}`, manager.token)).status, 404);
    assert.equal((await get('/accounts/not-an-id', manager.token)).status, 400);
    assert.equal((await get(`/accounts/00000000-0000-0000-0000-00000000dead`, manager.token)).status, 404);
  });

  test('filters, search, paging; % is a letter; a branch you do not work in is refused', async () => {
    const manager = await staff('manager');
    const tag = `Zz${Date.now()}`;
    for (const role of ['coach', 'reception']) {
      const id: string = (await ctx.admin.query(`INSERT INTO accounts (role, full_name, email) VALUES ($1,$2,$3) RETURNING id`, [role, `${tag} ${role}`, email()])).rows[0].id;
      await ctx.admin.query(`INSERT INTO account_branches (account_id, branch_id) VALUES ($1,$2)`, [id, BRANCH]);
    }
    const byName = await get(`/accounts?q=${tag}`, manager.token);
    assert.equal(byName.body.total, 2);
    assert.equal((await get(`/accounts?q=${tag}&role=coach`, manager.token)).body.total, 1);
    const page = await get(`/accounts?q=${tag}&limit=1&offset=1`, manager.token);
    assert.equal(page.body.accounts.length, 1);
    assert.equal(page.body.total, 2);
    assert.equal((await get('/accounts?q=%25', manager.token)).body.total, 0);
    assert.equal((await get(`/accounts?branchId=${await makeBranch()}`, manager.token)).status, 403);
    for (const bad of ['role=wizard', 'status=zzz', 'limit=0', 'limit=9999', 'offset=-1', 'limit=abc']) assert.equal((await get(`/accounts?${bad}`, manager.token)).status, 400, bad);
  });
});

describe('editing accounts', () => {
  test('a manager edits contact details of a coach; empty change and taken email are refused', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const other = await makeAccount({ role: 'coach' });
    const res = await patch(`/accounts/${coach.id}`, manager.token, { fullName: 'Renamed', phone: '+966500000123', locale: 'ar' });
    assert.equal(res.status, 200);
    assert.equal(res.body.fullName, 'Renamed');
    assert.equal(res.body.locale, 'ar');
    assert.equal((await patch(`/accounts/${coach.id}`, manager.token, {})).status, 400);
    assert.equal((await patch(`/accounts/${coach.id}`, manager.token, { email: other.email.toUpperCase() })).status, 409);
    assert.equal((await patch(`/accounts/${coach.id}`, manager.token, { phone: null })).status, 200);
    assert.equal((await row(coach.id)).phone, null);
  });

  test('a manager cannot edit another manager or an owner, but can edit themselves', async () => {
    const manager = await staff('manager');
    const peer = await staff('manager');
    const owner = await staff('owner');
    assert.equal((await patch(`/accounts/${peer.id}`, manager.token, { fullName: 'X' })).status, 403);
    assert.equal((await patch(`/accounts/${owner.id}`, manager.token, { fullName: 'X' })).status, 403);
    assert.equal((await patch(`/accounts/${manager.id}`, manager.token, { fullName: 'Me' })).status, 200);
    assert.equal((await patch(`/accounts/${peer.id}`, owner.token, { fullName: 'By owner' })).status, 200);
  });

  test('another branch cannot edit this person', async () => {
    const coach = await makeAccount({ role: 'coach' });
    const outsider = await staff('manager', [await makeBranch()]);
    assert.equal((await patch(`/accounts/${coach.id}`, outsider.token, { fullName: 'X' })).status, 404);
  });
});

describe('role changes', () => {
  test('a manager changes a coach to reception; same role, self, peers and customers are refused', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach', branchIds: [BRANCH] });
    const res = await post(`/accounts/${coach.id}/role`, manager.token, { role: 'reception', reason: 'Moved to the desk' });
    assert.equal(res.status, 201);
    assert.equal((await row(coach.id)).role, 'reception');
    assert.equal((await post(`/accounts/${coach.id}/role`, manager.token, { role: 'reception' })).status, 409);
    const self = await post(`/accounts/${manager.id}/role`, manager.token, { role: 'coach' });
    assert.equal(self.status, 403);
    assert.ok(codes(self).includes('CANNOT_ACT_ON_SELF'));
    const peer = await staff('manager');
    assert.equal((await post(`/accounts/${peer.id}/role`, manager.token, { role: 'coach' })).status, 403);
    assert.equal((await post(`/accounts/${coach.id}/role`, manager.token, { role: 'manager' })).status, 403);
    assert.equal((await post(`/accounts/${coach.id}/role`, manager.token, { role: 'owner' })).status, 400);
    const cust = await customer();
    const c = await post(`/accounts/${cust.id}/role`, manager.token, { role: 'coach' });
    assert.equal(c.status, 422);
    assert.ok(codes(c).includes('NOT_STAFF'));
    assert.deepEqual((await auditActions(coach.id)).filter((a) => a === 'account.role'), ['account.role']);
  });

  test('an owner can promote a coach to manager; a coach with classes ahead cannot change role', async () => {
    const owner = await staff('owner');
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    await makeClass({ startsAt: randomDay() + 8 * HOUR, coachId: coach.id });
    const blocked = await post(`/accounts/${coach.id}/role`, manager.token, { role: 'reception' });
    assert.equal(blocked.status, 409);
    assert.ok(codes(blocked).includes('COACH_HAS_CLASSES'));
    const free = await makeAccount({ role: 'coach' });
    assert.equal((await post(`/accounts/${free.id}/role`, owner.token, { role: 'manager' })).status, 201);
  });

  test('a role change applies on the very next request', async () => {
    const manager = await staff('manager');
    const target = await staff('reception');
    assert.equal((await get('/accounts', target.token)).status, 403);
    assert.equal((await post(`/accounts/${target.id}/role`, (await staff('owner')).token, { role: 'manager' })).status, 201);
    assert.equal((await get('/accounts', target.token)).status, 200);
    void manager;
  });
});

describe('locking, unlocking and passwords', () => {
  test('locking needs a reason, ends every sign-in at once, and unlocking restores it', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const session = await login(coach.email);
    assert.equal(session.status, 200);
    const token = session.body.accessToken;
    assert.equal((await get('/branches', token)).status, 200);
    assert.equal((await post(`/accounts/${coach.id}/status`, manager.token, { status: 'locked' })).status, 400);
    assert.equal((await post(`/accounts/${coach.id}/status`, manager.token, { status: 'locked', reason: 'Left the club' })).status, 201);
    assert.equal((await get('/branches', token)).status, 401);
    assert.equal((await login(coach.email)).status, 401);
    assert.equal((await api('POST', '/auth/refresh', { body: { refreshToken: session.body.refreshToken } })).status, 401);
    assert.equal((await post(`/accounts/${coach.id}/status`, manager.token, { status: 'locked', reason: 'again' })).status, 409);
    assert.equal((await post(`/accounts/${coach.id}/status`, manager.token, { status: 'active' })).status, 201);
    assert.equal((await login(coach.email)).status, 200);
    assert.equal((await post(`/accounts/${coach.id}/status`, manager.token, { status: 'deleted', reason: 'x' })).status, 400);
    assert.deepEqual((await auditActions(coach.id)).filter((a) => a === 'account.status'), ['account.status', 'account.status']);
  });

  test('you cannot lock yourself, a peer or an owner; a manager can lock a customer', async () => {
    const manager = await staff('manager');
    const peer = await staff('manager');
    const owner = await staff('owner');
    for (const id of [manager.id, peer.id, owner.id]) assert.equal((await post(`/accounts/${id}/status`, manager.token, { status: 'locked', reason: 'x' })).status, 403);
    const cust = await customer();
    assert.equal((await post(`/accounts/${cust.id}/status`, manager.token, { status: 'locked', reason: 'Abuse of staff' })).status, 201);
    assert.equal((await get('/bookings/mine', cust.token)).status, 401);
  });

  test('the short lockout after wrong passwords can be lifted by a manager', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    await ctx.admin.query(`UPDATE accounts SET failed_logins = 3, locked_until = now() + interval '30 minutes' WHERE id = $1`, [coach.id]);
    assert.equal((await login(coach.email)).status, 401);
    assert.equal((await post(`/accounts/${coach.id}/unlock`, manager.token)).status, 201);
    assert.equal((await login(coach.email)).status, 200);
    assert.equal((await post(`/accounts/${manager.id}/unlock`, manager.token)).status, 403);
  });

  test('a manager resets a staff password: the old one stops working and old sign-ins end', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const session = await login(coach.email);
    const res = await post(`/accounts/${coach.id}/reset-password`, manager.token, { newPassword: NEW_PW });
    assert.equal(res.status, 201);
    assert.equal((await login(coach.email, PASSWORD)).status, 401);
    assert.equal((await login(coach.email, NEW_PW)).status, 200);
    assert.equal((await api('POST', '/auth/refresh', { body: { refreshToken: session.body.refreshToken } })).status, 401);
    const log = (await ctx.admin.query(`SELECT detail::text AS d FROM audit_log WHERE entity_id = $1 AND action = 'account.password_reset'`, [coach.id])).rows[0].d;
    assert.ok(!log.includes(NEW_PW));
    assert.equal((await post(`/accounts/${coach.id}/reset-password`, manager.token, { newPassword: NEW_PW })).status, 400, 'the password it already has cannot be set again');
    assert.equal((await post(`/accounts/${coach.id}/reset-password`, manager.token, { newPassword: 'short' })).status, 400);
    assert.equal((await post(`/accounts/${manager.id}/reset-password`, manager.token, { newPassword: NEW_PW })).status, 403);
    assert.equal((await post(`/accounts/${(await customer()).id}/reset-password`, manager.token, { newPassword: NEW_PW })).status, 422);
    assert.equal((await post(`/accounts/${(await staff('manager')).id}/reset-password`, manager.token, { newPassword: NEW_PW })).status, 403);
  });
});

describe('branch membership', () => {
  test('a manager changes only their own branches; branches they do not manage are left alone', async () => {
    const b2 = await makeBranch();
    const b3 = await makeBranch();
    const manager = await staff('manager', [BRANCH, b2]);
    const coach = await makeAccount({ role: 'coach', branchIds: [BRANCH, b3] });
    const res = await put(`/accounts/${coach.id}/branches`, manager.token, { branchIds: [b2] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.branchIds, [b2]);
    assert.deepEqual((await branchesOf(coach.id)).sort(), [b2, b3].sort());
    assert.equal((await put(`/accounts/${coach.id}/branches`, manager.token, { branchIds: [b2, BRANCH] })).status, 200);
    assert.equal((await put(`/accounts/${coach.id}/branches`, manager.token, { branchIds: [await makeBranch()] })).status, 403);
    for (const bad of [{ branchIds: [] }, {}, { branchIds: ['x'] }]) assert.equal((await put(`/accounts/${coach.id}/branches`, manager.token, bad)).status, 400);
    assert.equal((await put(`/accounts/${manager.id}/branches`, manager.token, { branchIds: [BRANCH] })).status, 403);
    assert.equal((await put(`/accounts/${(await customer()).id}/branches`, manager.token, { branchIds: [BRANCH] })).status, 422);
  });

  test('a coach with classes ahead cannot be removed from that branch', async () => {
    const b2 = await makeBranch();
    const manager = await staff('manager', [BRANCH, b2]);
    const coach = await makeAccount({ role: 'coach', branchIds: [BRANCH, b2] });
    await makeClass({ startsAt: randomDay() + 8 * HOUR, coachId: coach.id });
    const res = await put(`/accounts/${coach.id}/branches`, manager.token, { branchIds: [b2] });
    assert.equal(res.status, 409);
    assert.ok(codes(res).includes('COACH_HAS_CLASSES'));
    assert.deepEqual((await branchesOf(coach.id)).sort(), [BRANCH, b2].sort());
  });

  test('a person who is already invisible to you cannot be touched', async () => {
    const outsider = await makeAccount({ role: 'coach', branchIds: [await makeBranch()] });
    const manager = await staff('manager');
    assert.equal((await put(`/accounts/${outsider.id}/branches`, manager.token, { branchIds: [BRANCH] })).status, 404);
    assert.deepEqual(await branchesOf(outsider.id).then((a) => a.includes(BRANCH)), false);
  });
});

describe('removing and restoring staff', () => {
  // Searched by email, because the test database holds many accounts and a plain list is cut at one page.
  const listed = async (token: string, id: string, email: string, query = '') => ((await get(`/accounts?branchId=${BRANCH}&staff=true&q=${encodeURIComponent(email)}${query}`, token)).body.accounts as { id: string }[]).some((a) => a.id === id);

  test('a removed person cannot sign in, leaves the lists and pickers, keeps their email and history, and can be restored', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const session = await login(coach.email);
    assert.equal(session.status, 200);
    assert.equal(await listed(manager.token, coach.id, coach.email), true);

    // The coach works in an arena with another coach, and is listed there.
    const arena = await post('/arenas', manager.token, { branchId: BRANCH, name: `Arena ${Date.now()}${n++}`, maxCapacity: 4, hours: [{ from: '08:00', to: '11:00' }], coachIds: [coach.id] });
    assert.equal(arena.status, 201, arena.text);
    const arenaCoaches = async () => ((await get(`/arenas?branchId=${BRANCH}`, manager.token)).body.arenas.find((x: Json) => x.id === arena.body.id).coaches as Json[]).map((x) => x.id);
    assert.deepEqual(await arenaCoaches(), [coach.id]);
    const warn = (await get(`/accounts/${coach.id}/upcoming`, manager.token)).body.arenas;
    assert.deepEqual(warn.map((x: Json) => [x.name, x.alone]), [[arena.body.name ?? warn[0].name, true]], 'the removal dialog is told which arenas, and that nobody else is there');

    const gone = await post(`/accounts/${coach.id}/remove`, manager.token, { reason: 'Left the club' });
    assert.equal(gone.status, 201, gone.text);
    assert.deepEqual(await arenaCoaches(), [], 'no longer a coach of the arena');
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM arena_coaches WHERE coach_id = $1`, [coach.id])).rows[0].n, 0);
    const logged = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1 AND action = 'account.status' ORDER BY id DESC LIMIT 1`, [coach.id])).rows[0].detail;
    assert.deepEqual(logged.leftArenas, [arena.body.id], 'the log says which arenas they left');
    assert.equal(gone.body.status, 'deleted');
    assert.equal((await get('/branches', session.body.accessToken)).status, 401, 'the open session ends at once');
    assert.equal((await login(coach.email)).status, 401);
    assert.equal(await listed(manager.token, coach.id, coach.email), false, 'not in the normal list');
    assert.equal(await listed(manager.token, coach.id, coach.email, '&status=deleted'), true, 'but found when removed people are asked for');
    const pickers = (await get(`/staff?branchId=${BRANCH}&role=coach`, manager.token)).body;
    assert.ok(!JSON.stringify(pickers).includes(coach.id), 'not offered as a coach');
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM accounts WHERE id = $1`, [coach.id])).rows[0].n, 1, 'the record stays');
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM account_branches WHERE account_id = $1`, [coach.id])).rows[0].n, 1);
    const taken = await post('/accounts', manager.token, body({ email: coach.email }));
    assert.equal(taken.status, 409, 'nobody else can take the email');
    assert.ok(codes(taken).includes('EMAIL_TAKEN'));
    assert.ok((await auditActions(coach.id)).includes('account.status'));

    assert.equal((await post(`/accounts/${coach.id}/remove`, manager.token, {})).status, 409, 'removing twice');
    assert.equal((await patch(`/accounts/${coach.id}`, manager.token, { fullName: 'Changed' })).status, 409, 'a removed account cannot be edited');

    const back = await post(`/accounts/${coach.id}/restore`, manager.token, {});
    assert.equal(back.status, 201, back.text);
    assert.equal((await login(coach.email)).status, 200);
    assert.equal(await listed(manager.token, coach.id, coach.email), true);
    assert.equal((await post(`/accounts/${coach.id}/restore`, manager.token, {})).status, 409, 'restoring someone who is not removed');
  });

  test('a coach with classes ahead, yourself, a higher role, a customer and the wrong role cannot be removed', async () => {
    const manager = await staff('manager');
    const busy = await makeAccount({ role: 'coach' });
    await makeClass({ startsAt: randomDay() + 8 * HOUR, coachId: busy.id });
    const blocked = await post(`/accounts/${busy.id}/remove`, manager.token, {});
    assert.equal(blocked.status, 409);
    assert.ok(codes(blocked).includes('COACH_HAS_CLASSES'));
    assert.equal((await row(busy.id)).status, 'active');

    assert.equal((await post(`/accounts/${manager.id}/remove`, manager.token, {})).status, 403, 'not yourself');
    const owner = await staff('owner');
    assert.equal((await post(`/accounts/${owner.id}/remove`, manager.token, {})).status, 403, 'not someone ranked above you');
    const cust = await customer();
    assert.equal((await post(`/accounts/${cust.id}/remove`, manager.token, {})).status, 422, 'a customer is not staff');

    const target = await makeAccount({ role: 'coach' });
    for (const path of [`/accounts/${target.id}/remove`, `/accounts/${target.id}/restore`]) {
      assert.equal((await api('POST', path)).status, 401, `${path} without sign-in`);
      for (const role of ['customer', 'coach', 'stable_hand', 'reception']) assert.equal((await api('POST', path, { token: (await staff(role)).token, body: {} })).status, 403, `${role} ${path}`);
    }
    assert.equal((await row(target.id)).status, 'active');
  });

  test('staff in another branch cannot be removed or restored', async () => {
    const manager = await staff('manager');
    const other = await makeBranch();
    const outsider = await makeAccount({ role: 'coach', branchIds: [other] });
    assert.equal((await post(`/accounts/${outsider.id}/remove`, manager.token, {})).status, 404);
    assert.equal((await post(`/accounts/${outsider.id}/restore`, manager.token, {})).status, 404);
    assert.equal((await row(outsider.id)).status, 'active');
  });

  test('a manager edits a name, email and phone; an email already in use is refused', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const other = await makeAccount({ role: 'coach' });
    const mail = email();
    const ok = await patch(`/accounts/${coach.id}`, manager.token, { fullName: 'Renamed Coach', email: mail, phone: phone() });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.fullName, 'Renamed Coach');
    assert.equal((await login(mail)).status, 200, 'signs in with the new email');
    const logged = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1 AND action = 'account.update' ORDER BY at DESC LIMIT 1`, [coach.id])).rows[0].detail;
    assert.deepEqual(logged.changes.fullName, { from: 'Test coach', to: 'Renamed Coach' }, 'the log keeps the old and the new name');
    assert.deepEqual(logged.changes.email, { from: coach.email, to: mail });
    const same = await patch(`/accounts/${coach.id}`, manager.token, { fullName: 'Renamed Coach' });
    assert.equal(same.status, 200);
    const again = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1 AND action = 'account.update' ORDER BY at DESC LIMIT 1`, [coach.id])).rows[0].detail;
    assert.deepEqual(again.changes, {}, 'a field that did not change is not listed');
    const clash = await patch(`/accounts/${coach.id}`, manager.token, { email: other.email });
    assert.equal(clash.status, 409);
    assert.ok(codes(clash).includes('EMAIL_TAKEN'));
    const cleared = await patch(`/accounts/${coach.id}`, manager.token, { phone: null });
    assert.equal(cleared.status, 200);
    assert.equal((await row(coach.id)).phone, null);
  });
});

describe('clearing the sessions of a coach before removing them', () => {
  test('the sessions ahead are listed with the riders booked; giving them to another coach or cancelling them lets the removal go through', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const next = await makeAccount({ role: 'coach' });
    const day = randomDay();
    const keep = await makeClass({ startsAt: day + 8 * HOUR, coachId: coach.id });
    const drop = await makeClass({ startsAt: day + 10 * HOUR, coachId: coach.id });
    await directBooking({ occurrenceId: keep, riderId: await readyRider() });
    await directBooking({ occurrenceId: keep, riderId: await readyRider() });

    const list = await get(`/accounts/${coach.id}/upcoming`, manager.token);
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(list.body.items.map((i: Json) => [i.id, i.booked, i.inSlot]), [[keep, 2, false], [drop, 0, false]], 'in time order, with the riders booked');
    assert.equal((await post(`/accounts/${coach.id}/remove`, manager.token, {})).status, 409, 'blocked while sessions are ahead');

    // Only coaches of that arena, and only if they are not already teaching then.
    const arenaOf = async (cls: string) => (await ctx.admin.query(`SELECT arena_id FROM occurrences WHERE id = $1`, [cls])).rows[0].arena_id as string;
    const offered = async () => (await get(`/accounts/${coach.id}/upcoming`, manager.token)).body.items.map((i: Json) => i.coachIds as string[]);
    assert.deepEqual(await offered(), [[], []], 'a coach who is not in the arena is not offered');
    await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [await arenaOf(keep), next.id]);
    await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [await arenaOf(drop), next.id]);
    assert.deepEqual(await offered(), [[next.id], [next.id]], 'a coach of the arena is offered');
    const clash = await makeClass({ startsAt: day + 10 * HOUR, coachId: next.id });
    assert.deepEqual(await offered(), [[next.id], []], 'not offered for the time they are already teaching');
    await ctx.admin.query(`UPDATE occurrences SET status = 'cancelled' WHERE id = $1`, [clash]);

    const moved = await patch(`/schedule/${keep}`, manager.token, { coachId: next.id });
    assert.equal(moved.status, 200, moved.text);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM bookings WHERE occurrence_id = $1 AND status <> 'cancelled'`, [keep])).rows[0].n, 2, 'the riders keep their places');
    const cancelled = await post(`/schedule/${drop}/cancel`, manager.token, { cause: 'club', reason: 'Coach left' });
    assert.equal(cancelled.status, 201, cancelled.text);

    assert.deepEqual((await get(`/accounts/${coach.id}/upcoming`, manager.token)).body.items, [], 'nothing left ahead');
    assert.equal((await post(`/accounts/${coach.id}/remove`, manager.token, { reason: 'Left the club' })).status, 201);
    assert.equal((await get(`/accounts/${next.id}/upcoming`, manager.token)).body.items.map((i: Json) => i.id).includes(keep), true, 'the other coach now has it');
  });

  test('a session given to a new coach belongs to the new coach, the riders keep their places and are told only when the time changes, and the old coach no longer has it', async () => {
    const manager = await staff('manager');
    const oldCoach = await staff('coach');
    const newCoach = await staff('coach');
    const start = randomDay() + 8 * HOUR;
    const session = await makeClass({ startsAt: start, coachId: oldCoach.id });
    await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) SELECT arena_id, $2 FROM occurrences WHERE id = $1 ON CONFLICT DO NOTHING`, [session, newCoach.id]);
    const families = [await customer(), await customer()];
    for (const f of families) await directBooking({ occurrenceId: session, riderId: f.riderId });
    // A coach who signs in sees their own sessions on the schedule.
    const whoHas = async (coach: { token: string }) => ((await get(`/schedule?branchId=${BRANCH}&from=${encodeURIComponent(new Date(start - HOUR).toISOString())}&to=${encodeURIComponent(new Date(start + 3 * HOUR).toISOString())}`, coach.token)).body as Json[]).map((o) => o.id);
    assert.deepEqual(await whoHas(oldCoach), [session]);
    assert.deepEqual(await whoHas(newCoach), [], 'the new coach has nothing at that time yet');

    const moved = await patch(`/schedule/${session}`, manager.token, { coachId: newCoach.id });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.body.ridersTold, 0, 'riders do not choose a coach, so they are not told when only the coach changes');

    assert.equal((await ctx.admin.query(`SELECT coach_id FROM occurrences WHERE id = $1`, [session])).rows[0].coach_id, newCoach.id, 'the session now belongs to the new coach');
    assert.deepEqual(await whoHas(newCoach), [session], 'the new coach sees it on their schedule');
    assert.deepEqual(await whoHas(oldCoach), [], 'the old coach no longer has it');
    assert.deepEqual((await get(`/accounts/${oldCoach.id}/upcoming`, manager.token)).body.items, []);
    assert.deepEqual((await get(`/accounts/${newCoach.id}/upcoming`, manager.token)).body.items.map((i: Json) => [i.id, i.booked]), [[session, 2]]);
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM bookings WHERE occurrence_id = $1 AND status IN ('confirmed','pending_office_payment')`, [session])).rows[0].n, 2, 'the riders keep their places');
    const mail = async (f: { id: string }) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM notification_outbox WHERE account_id = $1 AND event = 'class.changed'`, [f.id])).rows[0].n as number;
    for (const f of families) assert.equal(await mail(f), 0, 'no message for a coach-only change');
    // A new time does tell them.
    const later = await patch(`/schedule/${session}`, manager.token, { startsAt: new Date(start + 5 * HOUR).toISOString() });
    assert.equal(later.status, 200, later.text);
    assert.equal(later.body.ridersTold, 2, 'both riders are told when the time changes');
    for (const f of families) assert.ok((await mail(f)) >= 1, 'a message is queued for each family');
    assert.ok((await auditActions(session)).includes('occurrence.update'), 'the change is in the activity log');
    const details = (await ctx.admin.query(`SELECT detail FROM audit_log WHERE entity_id = $1 AND action = 'occurrence.update' ORDER BY id`, [session])).rows.map((r) => r.detail);
    assert.deepEqual(details.find((d) => d.changes.coachId)?.changes.coachId, { from: oldCoach.id, to: newCoach.id }, 'the coach change is in the activity log');
  });

  test('a ride inside a slot is listed once, by its slot, because the slot is what gets moved or cancelled', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    const ride = await makeClass({ startsAt: randomDay() + 8 * HOUR, coachId: coach.id });
    await directBooking({ occurrenceId: ride, riderId: await readyRider() }); // booked before the ride is put in a slot, which would ask for a horse
    const o = (await ctx.admin.query(`SELECT branch_id, arena_id, during, capacity FROM occurrences WHERE id = $1`, [ride])).rows[0];
    const slot = (await ctx.admin.query(`INSERT INTO slots (branch_id, arena_id, coach_id, during, capacity) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [o.branch_id, o.arena_id, coach.id, o.during, o.capacity])).rows[0].id;
    await ctx.admin.query(`UPDATE occurrences SET slot_id = $2 WHERE id = $1`, [ride, slot]);
    const list = await get(`/accounts/${coach.id}/upcoming`, manager.token);
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(list.body.items.map((i: Json) => [i.id, i.inSlot, i.booked]), [[slot, true, 1]]);
  });

  test('only managers and owners see the list, and not for people in another branch', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    assert.equal((await api('GET', `/accounts/${coach.id}/upcoming`)).status, 401);
    for (const role of ['customer', 'coach', 'stable_hand', 'reception']) assert.equal((await api('GET', `/accounts/${coach.id}/upcoming`, { token: (await staff(role)).token })).status, 403, role);
    const other = await makeBranch();
    const outsider = await makeAccount({ role: 'coach', branchIds: [other] });
    assert.equal((await get(`/accounts/${outsider.id}/upcoming`, manager.token)).status, 404);
    const cust = await customer();
    assert.equal((await get(`/accounts/${cust.id}/upcoming`, manager.token)).status, 422, 'a customer is not staff');
    void manager;
  });
});

describe('where a coach shows up after an edit, and where they stop after a removal', () => {
  test('the new name appears on every screen that lists the coach, and a removed coach leaves every list and cannot be picked again', async () => {
    const manager = await staff('manager');
    const coach = await makeAccount({ role: 'coach' });
    // The test database holds many coaches, and the pickers show the first page by name, so this coach is named to come first.
    const was = `Aaa Coach ${Date.now()}${n++}`;
    const now = `Aab Renamed ${Date.now()}${n++}`;
    await ctx.admin.query(`UPDATE accounts SET full_name = $2 WHERE id = $1`, [coach.id, was]);
    const other = await makeAccount({ role: 'coach' });
    const start = randomDay() + 8 * HOUR;
    const session = await makeClass({ startsAt: start, coachId: coach.id });
    const spare = await makeClass({ startsAt: start + 4 * HOUR, coachId: other.id });
    const arenaId = (await ctx.admin.query(`SELECT arena_id FROM occurrences WHERE id = $1`, [session])).rows[0].arena_id as string;
    for (const c of [coach, other]) await ctx.admin.query(`INSERT INTO arena_coaches (arena_id, coach_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [arenaId, c.id]);
    const at = (ms: number) => encodeURIComponent(new Date(ms).toISOString());

    // Every place a coach is listed, as the name each one shows (null when the coach is not there).
    const screens = async () => ({
      'staff list': ((await get(`/accounts?branchId=${BRANCH}&staff=true&q=${encodeURIComponent(coach.email)}`, manager.token)).body.accounts as Json[]).find((a) => a.id === coach.id)?.fullName ?? null,
      'coach picker': ((await get(`/staff?branchId=${BRANCH}&role=coach`, manager.token)).body.staff as Json[]).find((a) => a.id === coach.id)?.fullName ?? null,
      'arenas': (((await get(`/arenas?branchId=${BRANCH}`, manager.token)).body.arenas as Json[]).find((a) => a.id === arenaId)?.coaches as Json[]).find((a) => a.id === coach.id)?.name ?? null,
      'free coaches for a time': ((await get(`/schedule/availability?branchId=${BRANCH}&startsAt=${at(start + 8 * HOUR)}`, manager.token)).body.coaches as Json[]).find((a) => a.id === coach.id)?.name ?? null,
      'schedule': ((await get(`/schedule?branchId=${BRANCH}&from=${at(start - HOUR)}&to=${at(start + 2 * HOUR)}`, manager.token)).body as Json[]).find((o) => o.id === session)?.coachName ?? null,
    });

    const first = await screens();
    assert.ok(Object.values(first).every((x) => x === was), `before: ${JSON.stringify(first)}`);

    // An edit: the new name is on every screen.
    assert.equal((await patch(`/accounts/${coach.id}`, manager.token, { fullName: now })).status, 200);
    const renamed = await screens();
    assert.ok(Object.values(renamed).every((x) => x === now), `after the edit: ${JSON.stringify(renamed)}`);
    const log = ((await get(`/audit-log?branchId=${BRANCH}&entityId=${coach.id}`, manager.token)).body.entries as Json[]).find((e) => e.action === 'account.update');
    assert.equal(log?.entityName, now, 'the activity log names them');

    // A removal: they leave every list. The session goes to the other coach first, as the dialog asks.
    assert.equal((await patch(`/schedule/${session}`, manager.token, { coachId: other.id })).status, 200);
    assert.equal((await post(`/accounts/${coach.id}/remove`, manager.token, {})).status, 201);
    const gone = await screens();
    assert.deepEqual(gone, { 'staff list': null, 'coach picker': null, 'arenas': null, 'free coaches for a time': null, 'schedule': 'Test coach' }, `after the removal: ${JSON.stringify(gone)}`);
    // (the schedule line is the other coach now: the session was handed over, so the removed coach is not on it)

    // And they cannot be chosen again: not for a session, not for an arena.
    assert.ok([400, 409, 422].includes((await patch(`/schedule/${spare}`, manager.token, { coachId: coach.id })).status), 'not for a session');
    assert.equal((await api('PATCH', `/arenas/${arenaId}`, { token: manager.token, body: { coachIds: [coach.id] } })).status, 400, 'not for an arena');
    // Their history stays: a cancelled past session still names them.
    assert.equal((await ctx.admin.query(`SELECT count(*)::int AS n FROM accounts WHERE id = $1 AND status = 'deleted'`, [coach.id])).rows[0].n, 1);
  });
});
