// Skill levels a club adds after the three usual ones (migration 0055).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, makeBranch, startApp, stopApp } from './helpers.ts';
import { post, staff } from './flow-helpers.ts';
import type { Json } from './helpers.ts';

before(startApp);
after(stopApp);

describe('adding a skill level', () => {
  test('a named level is added after the others and can be used; it must keep a name, come in order and not repeat one', async () => {
    const branchId = await makeBranch();
    const manager = await staff('manager', [branchId]);
    const save = (names: Json) => api('PUT', '/skill-levels', { token: manager.token, body: { branchId, names } });
    const levels = async () => (await api('GET', `/skill-levels?branchId=${branchId}`, { token: manager.token })).body.levels.map((l: Json) => l.level);
    assert.equal((await levels()).length, 3);

    assert.equal((await save({ level_5: 'Skipped ahead' })).status, 422);
    const added = await save({ level_4: 'Expert' });
    assert.equal(added.status, 200, added.text);
    assert.deepEqual(await levels(), ['beginner', 'intermediate', 'advanced', 'level_4']);
    assert.equal((await save({ level_4: '' })).status, 422);
    assert.equal((await save({ level_5: 'expert' })).status, 422);

    const limits = (await api('GET', `/horse-levels?branchId=${branchId}`, { token: manager.token })).body.levels.map((l: Json) => l.level);
    assert.deepEqual(limits, ['beginner', 'intermediate', 'advanced', 'level_4']);
    const horse = await post('/horses', manager.token, { branchId, name: 'Expert horse', levels: ['level_4'] });
    assert.equal(horse.status, 201, horse.text);
  });
});
