import { expect, test } from '@playwright/test';
import { signIn, STAFF } from './helpers.mjs';

test('a script error in the browser is reported to the server log', async ({ page }) => {
  await signIn(page, STAFF.reception);
  const sent = page.waitForRequest((r) => r.url().endsWith('/client-logs') && r.method() === 'POST');
  await page.evaluate(() => { setTimeout(() => { throw new Error('e2e deliberate error'); }, 0); });
  const body = (await sent).postDataJSON();
  expect(body).toMatchObject({ kind: 'error', message: 'e2e deliberate error' });
  expect(body.page).toBe('/');
  expect(JSON.stringify(body)).not.toContain('?'); // no query string travels
});
