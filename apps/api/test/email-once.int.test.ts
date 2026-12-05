// One email belongs to one person: a registered address cannot register anybody again, in any capital letters.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, startApp, stopApp } from './helpers.ts';
import { post, staff } from './flow-helpers.ts';

let R: Awaited<ReturnType<typeof staff>>;
let M: Awaited<ReturnType<typeof staff>>;
before(async () => {
  await startApp();
  R = await staff('reception');
  M = await staff('manager');
});
after(stopApp);

let n = 0;
const uniq = () => `${Date.now()}-${n++}`;
const address = () => `once-${uniq()}@example.test`;
const adult = (email: string | undefined, extra: Record<string, unknown> = {}) =>
  post('/riders', R.token, { branchId: BRANCH, fullName: `Adult ${uniq()}`, dateOfBirth: '1990-03-03', weightKg: 60, isWalkIn: !email, phone: '0501234567', ...(email ? { email } : {}), ...extra });
const child = () => ({ fullName: `Kid ${uniq()}`, dateOfBirth: '2017-03-03', weightKg: 30, level: 'beginner' });
const family = (parent: Record<string, unknown>, extra: Record<string, unknown> = {}) => post('/riders/families', R.token, { branchId: BRANCH, parent, children: [child()], ...extra });
const newParent = (email: string) => ({ name: `Parent ${uniq()}`, phone: '0501234568', email, allowLogin: true });
const ridersWith = async (email: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM riders WHERE lower(email) = lower($1)`, [email])).rows[0].n as number;
const refused = (r: { status: number; body: { problems?: { code: string }[] }; text: string }) => {
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.problems?.[0]?.code, 'EMAIL_TAKEN', r.text);
};

describe('an email registers one person', () => {
  test('an adult cannot be registered again with the same email, in any capitals', async () => {
    const email = address();
    assert.equal((await adult(email)).status, 201);
    const again = await adult(email.toUpperCase());
    refused(again);
    assert.match(again.text, /already registered to Adult/);
    assert.equal(await ridersWith(email), 1);
  });

  test('two registrations at the same moment save only one', async () => {
    const email = address();
    const both = await Promise.all([adult(email), adult(email)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  });

  test('riders without an email are not affected', async () => {
    assert.equal((await adult(undefined)).status, 201);
    assert.equal((await adult(undefined)).status, 201);
  });

  test('a new parent cannot use a registered email; the existing parent can add more children, or only themselves', async () => {
    const email = address();
    const first = await family(newParent(email));
    assert.equal(first.status, 201, first.text);
    const again = await family(newParent(email));
    refused(again);
    assert.match(again.text, /choose Existing parent/i);
    refused(await adult(email));
    const parent = { accountId: first.body.parentId };
    assert.equal((await family(parent)).status, 201);
    const only = await family(parent, { children: [], parentRides: { dateOfBirth: '1985-01-01', weightKg: 70, level: 'beginner' } });
    assert.equal(only.status, 201, only.text);
    assert.equal(only.body.riderIds.length, 1);
    assert.equal((await family(parent, { children: [] })).status, 400);
  });

  test('somebody who only signed up online, and is nobody’s rider or parent yet, can be registered', async () => {
    const email = address();
    await ctx.admin.query(`INSERT INTO accounts (role, full_name, email) VALUES ('customer','Signed Up',$1)`, [email]);
    assert.equal((await adult(email)).status, 201);
    refused(await adult(email));
  });

  test('a registered email cannot be given to another person by editing, adding a guardian or adding staff', async () => {
    const email = address();
    assert.equal((await adult(email)).status, 201);
    const other = await adult(address());
    const detail = await api('GET', `/riders/${other.body.id}`, { token: R.token });
    refused(await api('PATCH', `/riders/${other.body.id}/account`, { token: R.token, body: { accountId: detail.body.accountId, email } }));
    refused(await api('PATCH', `/riders/${other.body.id}`, { token: R.token, body: { email } }));
    refused(await post('/accounts/customers', R.token, { branchId: BRANCH, fullName: 'Guardian', email }));
    refused(await post('/accounts', M.token, { role: 'coach', fullName: 'Coach Copy', email, password: 'A-long-password-1', branchIds: [BRANCH] }));
    // Saving a rider's own address again is not a second registration.
    const same = await api('PATCH', `/riders/${other.body.id}/account`, { token: R.token, body: { accountId: detail.body.accountId, email: detail.body.loginEmail, fullName: 'Renamed' } });
    assert.equal(same.status, 200, same.text);
    assert.equal((await api('PATCH', `/riders/${other.body.id}`, { token: R.token, body: { email: detail.body.loginEmail } })).status, 200);
  });
});
