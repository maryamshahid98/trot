import { defineConfig, devices } from '@playwright/test';
import { API_URL, ROOT, WEB_PORT, WEB_URL } from './env.mjs';

export default defineConfig({
  testDir: './tests',
  outputDir: '../test-results',
  // One at a time, and no second try: a test that only sometimes passes is a failure.
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { outputFolder: '../playwright-report', open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: WEB_URL,
    locale: 'en-GB',
    timezoneId: 'Asia/Dubai',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    { command: 'node e2e/start-api.mjs', cwd: ROOT, url: `${API_URL}/health`, timeout: 180_000, reuseExistingServer: false },
    { command: `npm --workspace @saddlio/web run dev -- --port ${WEB_PORT}`, cwd: ROOT, url: WEB_URL, timeout: 60_000, reuseExistingServer: false },
  ],
});
