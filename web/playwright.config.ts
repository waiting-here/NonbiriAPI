import { defineConfig, devices } from '@playwright/test';
import { FIXTURE_ORIGIN } from './test/e2e/ports';

export default defineConfig({
  testDir: './test/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  // Smoke specs isolate browser state in fresh contexts. Suites using a
  // shared live backend have separate configs and stay single-worker.
  workers: process.env.CI === 'true' ? 2 : 1,
  retries: 0,
  maxFailures: process.env.CI ? 0 : 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: [['line']],
  outputDir: 'test-results/playwright',
  preserveOutput: 'failures-only',
  globalSetup: './test/e2e/global-setup.mjs',
  use: {
    baseURL: FIXTURE_ORIGIN,
    headless: true,
    serviceWorkers: 'block',
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium' },
    },
  ],
});
