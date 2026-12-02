import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, BRANCH, ctx, makeAccount, makeBranch, startApp, stopApp } from './helpers.ts';
import { staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

describe('long lists come in pages', () => {
  test('horses: a page and the total; without a limit the whole list, as the pickers need', async () => {
    const branch = await makeBranch();
    const m = await staff('manager', [branch]);
    for (const n of ['Anna', 'Bella', 'Cleo', 'Dune', 'Echo']) await ctx.admin.query(`INSERT INTO horses (branch_id, name) VALUES ($1,$2)`, [branch, `${n} ${Date.now()}`]);
    const page1 = await api('GET', `/horses?branchId=${branch}&limit=2&offset=0`, { token: m.token });
    const page3 = await api('GET', `/horses?branchId=${branch}&limit=2&offset=4`, { token: m.token });
    const all = await api('GET', `/horses?branchId=${branch}`, { token: m.token });
    assert.deepEqual([page1.status, page1.body.total, page1.body.horses.length], [200, 5, 2], page1.text);
    assert.deepEqual([page3.body.total, page3.body.horses.length], [5, 1]);
    assert.deepEqual([all.body.total, all.body.horses.length], [5, 5]);
    assert.notEqual(page1.body.horses[0].id, page3.body.horses[0].id);
    assert.equal((await api('GET', `/horses?branchId=${branch}&limit=0`, { token: m.token })).status, 400);
    const search = await api('GET', `/horses?branchId=${branch}&q=bella&limit=10`, { token: m.token });
    assert.deepEqual([search.body.total, search.body.horses.length], [1, 1]);
  });
});


describe('the staff list', () => {
  test('staff=true leaves customers out', async () => {
    const m = await staff('manager');
    const c = await makeAccount({ role: 'customer', branchIds: [BRANCH] });
    const find = (email: string, extra: string) => api('GET', `/accounts?branchId=${BRANCH}&q=${encodeURIComponent(email)}${extra}`, { token: m.token });
    const all = await find(c.email, '');
    const only = await find(c.email, '&staff=true');
    assert.deepEqual([all.status, all.body.total], [200, 1], all.text);
    assert.deepEqual([only.status, only.body.total], [200, 0], only.text);
    assert.equal((await find(m.email, '&staff=true')).body.total, 1, 'staff are still listed');
  });
});
