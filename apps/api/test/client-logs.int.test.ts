// The web portal reports its own errors to the API, which writes them to the server log (see src/client-logs).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import { api, resetRateLimits, startApp, stopApp } from './helpers.ts';

before(startApp);
after(stopApp);

/** Runs fn while collecting everything the API logs (tests normally run with the log switched off). */
async function collecting(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const keep = (m: unknown, ...rest: unknown[]) => void lines.push([m, ...rest].map(String).join(' '));
  Logger.overrideLogger({ log: keep, warn: keep, error: keep, fatal: keep });
  try { await fn(); } finally { Logger.overrideLogger(false); }
  return lines;
}
const report = (body: unknown) => api('POST', '/client-logs', { body });

describe('POST /client-logs', () => {
  test('a report from someone not signed in is accepted and written to the log', async () => {
    const lines = await collecting(async () => {
      const r = await report({ kind: 'render', message: 'x is undefined', stack: 'at Foo', page: '/calendar', requestId: 'abc-123' });
      assert.equal(r.status, 204);
    });
    const line = lines.find((l) => l.includes('render: x is undefined'));
    assert.ok(line, lines.join('\n'));
    assert.match(line, /page=\/calendar/);
    assert.match(line, /request=abc-123/);
  });

  test('a failed API call is a warning with its status and call', async () => {
    const lines = await collecting(async () => {
      assert.equal((await report({ kind: 'api', message: 'Something went wrong on our side.', call: 'GET /api/bookings', status: 500 })).status, 204);
    });
    assert.ok(lines.some((l) => l.includes('api:') && l.includes('call=GET /api/bookings') && l.includes('status=500')), lines.join('\n'));
  });

  test('bad or oversized reports are refused, and nothing is logged for them', async () => {
    const lines = await collecting(async () => {
      assert.equal((await report({ kind: 'nonsense', message: 'x' })).status, 400);
      assert.equal((await report({ kind: 'error', message: 'x'.repeat(501) })).status, 400);
      assert.equal((await report({ kind: 'error', message: 'a\u0000b' })).status, 400);
      assert.equal((await report({ kind: 'error' })).status, 400);
    });
    assert.ok(!lines.some((l) => l.includes('error: ')), lines.join('\n'));
  });

  test('a flood from one address is cut off quietly after 30 a minute', async () => {
    await resetRateLimits();
    const lines = await collecting(async () => {
      for (let i = 0; i < 35; i++) assert.equal((await report({ kind: 'error', message: `flood ${i}` })).status, 204);
    });
    assert.equal(lines.filter((l) => l.includes('error: flood')).length, 30);
    await resetRateLimits();
  });
});
