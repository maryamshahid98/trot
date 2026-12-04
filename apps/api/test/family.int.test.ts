import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, login, makeAccount, PASSWORD, startApp, stopApp, tokenFor } from './helpers.ts';

before(startApp);
after(stopApp);

async function person(role: string) {
  const acct = await makeAccount({ role, branchIds: [BRANCH] });
  return { ...acct, token: await tokenFor(acct) };
}
const post = (path: string, token: string | undefined, body: unknown = {}) => api('POST', path, { token, body });
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const child = (fullName: string, dateOfBirth = '2015-05-30') => ({ fullName, dateOfBirth, weightKg: 35, level: 'advanced' });

describe('registering a family', () => {
  test('children and a riding parent are saved together under one account, at their starting levels', async () => {
    const R = await person('reception');
    const email = `fam${stamp()}@example.test`;
    const body = {
      branchId: BRANCH,
      parent: { name: `Parent ${stamp()}`, phone: '0559954786', email, allowLogin: true },
      children: [child(`Kid A ${stamp()}`), child(`Kid B ${stamp()}`)],
      parentRides: { dateOfBirth: '1985-02-01', weightKg: 80, level: 'intermediate' },
    };
    const made = await post('/riders/families', R.token, body);
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.riderIds.length, 3);
    const rows = (await ctx.admin.query(
      `SELECT r.level, r.account_id = $2 AS own, EXISTS (SELECT 1 FROM guardian_riders g WHERE g.rider_id = r.id AND g.guardian_account_id = $2) AS ward
         FROM riders r WHERE r.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], r.id)`,
      [made.body.riderIds, made.body.parentId],
    )).rows;
    assert.deepEqual(rows.map((r) => [r.level, r.own === true, r.ward]), [['advanced', false, true], ['advanced', false, true], ['intermediate', true, false]]);
    // A later child joins the same parent, found on file.
    const later = await post('/riders/families', R.token, { branchId: BRANCH, parent: { accountId: made.body.parentId }, children: [child(`Kid C ${stamp()}`)] });
    assert.equal(later.status, 201, later.text);
    assert.equal(later.body.parentId, made.body.parentId);
  });

  test('all or nothing: an adult among the children saves no one', async () => {
    const R = await person('reception');
    const email = `fam${stamp()}@example.test`;
    const bad = await post('/riders/families', R.token, {
      branchId: BRANCH, parent: { name: 'P', phone: '0501112223', email, allowLogin: true }, children: [child(`Kid ${stamp()}`), child(`Grown ${stamp()}`, '1990-01-01')],
    });
    assert.equal(bad.status, 422, bad.text);
    assert.equal((await ctx.admin.query(`SELECT 1 FROM accounts WHERE email = $1`, [email])).rowCount, 0);
  });

  test('the list shows riders under their parent, filtered by kind and found by mobile or email', async () => {
    const R = await person('reception');
    const tag = stamp();
    const phone = `055${tag.slice(-7)}`;
    const email = `list${tag}@example.test`;
    const made = await post('/riders/families', R.token, {
      branchId: BRANCH, parent: { name: `Zed Parent ${tag}`, phone, email, allowLogin: true }, children: [child(`Kid One ${tag}`), child(`Kid Two ${tag}`, '2018-01-01')],
    });
    assert.equal(made.status, 201, made.text);
    const find = async (q: string, view = 'all') => (await api('GET', `/riders/directory?branchId=${BRANCH}&view=${view}&q=${encodeURIComponent(q)}`, { token: R.token })).body;
    for (const q of [phone, email, `Zed Parent ${tag}`]) {
      const got = await find(q);
      assert.equal(got.totalFamilies, 1, `${q}: ${JSON.stringify(got)}`);
      assert.equal(got.families[0].parent.wards, 2);
      assert.equal(got.families[0].riders.length, 2);
    }
    // One child's name finds that child, still under the parent. The parent does not ride, so is no rider.
    const one = await find(`Kid Two ${tag}`);
    assert.deepEqual([one.total, one.families[0].parent.name], [1, `Zed Parent ${tag}`]);
    assert.equal((await find(tag, 'adults')).total, 0);
    assert.equal((await find(tag, 'children')).total, 2);
    assert.equal((await api('GET', `/riders/directory?branchId=${BRANCH}`, { token: (await person('coach')).token })).status, 403);
  });

  test('a new parent is welcomed once without a password; the desk can correct the parent, and the old email is told', async () => {
    const R = await person('reception');
    const tag = stamp();
    const email = `old${tag}@example.test`;
    const next = `new${tag}@example.test`;
    const made = await post('/riders/families', R.token, { branchId: BRANCH, parent: { name: 'Wrong Name', phone: `055${tag.slice(-7)}`, email, allowLogin: true }, children: [child(`Kid ${tag}`)] });
    assert.equal(made.status, 201, made.text);
    const { parentId } = made.body;
    const kid = made.body.riderIds[0];
    const mail = async (event: string) => (await ctx.admin.query(`SELECT to_address AS "to", body FROM notification_outbox WHERE account_id = $1 AND event = $2 ORDER BY id`, [parentId, event])).rows;
    assert.deepEqual((await mail('auth.welcome')).map((m) => m.to), [email]);
    assert.match((await mail('auth.welcome'))[0].body, /First time here/);
    // A second child does not send it again.
    await post('/riders/families', R.token, { branchId: BRANCH, parent: { accountId: parentId }, children: [child(`Kid two ${tag}`)] });
    assert.equal((await mail('auth.welcome')).length, 1);

    const fixed = await api('PATCH', `/riders/${kid}/account`, { token: R.token, body: { accountId: parentId, fullName: 'Right Name', phone: '0501234567', email: next, allowLogin: true } });
    assert.equal(fixed.status, 200, fixed.text);
    assert.deepEqual((await mail('auth.email_changed')).map((m) => m.to), [email]);
    assert.deepEqual((await mail('auth.welcome')).map((m) => m.to), [email, next]);
    const emergency = (await ctx.admin.query(`SELECT emergency_contact AS e FROM riders WHERE id = $1`, [kid])).rows[0].e;
    assert.deepEqual([emergency.name, emergency.phone], ['Right Name', '0501234567']);

    // Another account's email is refused, and so is an account that is not this rider's.
    const other = await person('customer');
    assert.equal((await api('PATCH', `/riders/${kid}/account`, { token: R.token, body: { accountId: parentId, email: other.email } })).status, 409);
    assert.equal((await api('PATCH', `/riders/${kid}/account`, { token: R.token, body: { accountId: other.id, email: `x${tag}@example.test` } })).status, 404);
    assert.equal((await api('PATCH', `/riders/${kid}/account`, { token: other.token, body: { accountId: parentId } })).status, 403);
    assert.equal((await post(`/riders/${kid}/login-email`, R.token, { accountId: parentId })).status, 201);
  });

  test('without login a parent needs no email; with login they do; families cannot be added by customers', async () => {
    const R = await person('reception');
    const noEmail = await post('/riders/families', R.token, { branchId: BRANCH, parent: { name: 'P', phone: '0501112224', allowLogin: false }, children: [child(`Kid ${stamp()}`)] });
    assert.equal(noEmail.status, 201, noEmail.text);
    const needs = await post('/riders/families', R.token, { branchId: BRANCH, parent: { name: 'P', phone: '0501112225', allowLogin: true }, children: [child(`Kid ${stamp()}`)] });
    assert.equal(needs.status, 400, needs.text);
    assert.equal((await post('/riders/families', (await person('customer')).token, {})).status, 403);
  });

  test('"Allow Login Credentials: No" refuses sign-in, and staff can turn it on later', async () => {
    const R = await person('reception');
    const email = `fam${stamp()}@example.test`;
    const made = await post('/riders/families', R.token, { branchId: BRANCH, parent: { name: 'P', phone: '0501112226', email, allowLogin: false }, children: [child(`Kid ${stamp()}`)] });
    assert.equal(made.status, 201, made.text);
    // Even with a password on the account, it may not be used.
    const other = await person('customer');
    await ctx.admin.query(`UPDATE accounts SET password_hash = (SELECT password_hash FROM accounts WHERE id = $2) WHERE id = $1`, [made.body.parentId, other.id]);
    assert.equal((await login(email, PASSWORD)).status, 401);
    const on = await post(`/riders/${made.body.riderIds[0]}/login`, R.token, { accountId: made.body.parentId, allowLogin: true });
    assert.equal(on.status, 201, on.text);
    assert.equal((await login(email, PASSWORD)).status, 200);
    // Someone else's account cannot be switched through this rider.
    assert.equal((await post(`/riders/${made.body.riderIds[0]}/login`, R.token, { accountId: other.id, allowLogin: false })).status, 404);
  });
});
