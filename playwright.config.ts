import { defineConfig } from '@playwright/test';

// Needs ports 3100/4100 free: stop `pnpm dev` first. Requires `pnpm build`.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.e2e.ts',
  workers: 2,
  fullyParallel: true,
  timeout: 60_000,
  // Generous: a small computer running two browsers and Docker can stand still for seconds. Speed is measured elsewhere.
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  // On GitHub, a failed test is also named on the page of the run.
  reporter: [['list'], ['html', { open: 'never' }], ...(process.env.CI ? [['github'] as const] : [])],
  // Without a limit, one wrong selector waits for the whole test timeout.
  use: {
    baseURL: 'http://localhost:3100',
    channel: 'chrome',
    // A stored file from the test before must never answer. The tests about the app on the phone switch it on.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    actionTimeout: 30_000,
  },
  webServer: [
    {
      command: 'node --import tsx tests/e2e/serve-api.ts',
      url: 'http://127.0.0.1:4100/api/v1/health/ready',
      // TEST_LOG=info shows how long every request took.
      stdout: process.env.TEST_LOG ? 'pipe' : 'ignore',
      timeout: 120_000,
    },
    {
      command: 'node .next/standalone/apps/web/server.js',
      cwd: 'apps/web',
      url: 'http://localhost:3100',
      timeout: 120_000,
      env: { KRAMIK_DEV_INBOX: '1', PORT: '3100', HOSTNAME: '127.0.0.1' },
    },
  ],
});
