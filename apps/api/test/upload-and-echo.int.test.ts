// Evidence behind two warnings GitHub's code scanning raised and that were judged false alarms. If either ever stops
// being true, these fail.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, startApp, stopApp } from './helpers.ts';
import { post, staff } from './flow-helpers.ts';

before(startApp);
after(stopApp);

// Bodies that have a "length" or look like data without being a file.
const NOT_FILES = ['["%PDF-"]', '[37,80,68,70,45]', '{"length":9,"0":37}', '"%PDF-1.4"', '{"type":"Buffer","data":[37,80,68,70,45]}'];
const SCRIPT = encodeURIComponent('<script>alert(1)</script>');

describe('type confusion: only real file bytes are treated as a file', () => {
  test('incident evidence refuses anything that merely looks like one', async () => {
    const coach = await staff('coach');
    const made = await post('/incidents', coach.token, { severity: 'low', kind: 'fall', description: 'Slipped while mounting.', occurredAt: new Date(Date.now() - 3_600_000).toISOString() });
    assert.equal(made.status, 201, made.text);
    for (const rawBody of NOT_FILES) {
      const r = await api('PUT', `/incidents/${made.body.id}/file`, { token: coach.token, rawBody, headers: { 'content-type': 'application/json' } });
      assert.ok(r.status === 415 || r.status === 400, `${rawBody} answered ${r.status}`);
    }
  });
});

describe('script injection: what is typed into the address never comes back as a web page', () => {
  test('the horse lookups answer with data only, even for script input', async () => {
    const manager = await staff('manager');
    const id = '00000000-0000-0000-0000-000000000000';
    for (const path of [
      `/horses/free?riderId=${SCRIPT}&ids=${SCRIPT}`, `/horses/free?riderId=${id}&ids=${id}&${SCRIPT}=${SCRIPT}`,
      `/schedule/${SCRIPT}/horses/suggestions`, `/schedule/${id}/horses/suggestions?riderId=${SCRIPT}`, `/schedule/${id}/horses/suggestions?${SCRIPT}=1`,
    ]) {
      const r = await api('GET', path, { token: manager.token });
      assert.ok(r.status < 500, `${path} answered ${r.status}`);
      assert.match(r.headers.get('content-type') ?? '', /^application\/json/, path);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', path);
    }
  });
});
