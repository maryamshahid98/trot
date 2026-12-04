// A message queued by a request goes out at once, without waiting for the background job.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, appConfig, ctx, makeBranch, startApp, stopApp } from './helpers.ts';

// A branch of its own: only the newest few messages of a branch are sent straight away, so messages that other test files
// queue on the shared branch at the same moment could push this one out.
let branchId = '';
before(async () => {
  await startApp();
  branchId = await makeBranch();
});
after(stopApp);

const address = () => `now${Date.now()}-${Math.floor(Math.random() * 1e6)}@trot-test.invalid`;
const status = async (email: string) =>
  (await ctx.admin.query(`SELECT o.status FROM notification_outbox o JOIN accounts a ON a.id = o.account_id WHERE a.email = $1`, [email])).rows.map((r) => r.status);
const register = (email: string) => api('POST', '/auth/register', { body: { fullName: 'Quick Parent', email, branchId } });

describe('sending straight away', () => {
  test('a sign-up code is sent before the answer, where nothing runs between requests', async () => {
    appConfig().notifications.immediate = true;
    const email = address();
    assert.equal((await register(email)).status, 200);
    assert.deepEqual(await status(email), ['sent']);
  });

  test('switched off, it stays queued for the background job', async () => {
    appConfig().notifications.immediate = false;
    const email = address();
    assert.equal((await register(email)).status, 200);
    assert.deepEqual(await status(email), ['queued']);
  });
});
