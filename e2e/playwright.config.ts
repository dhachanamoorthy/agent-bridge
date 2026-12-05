import { defineConfig, devices } from '@playwright/test';

const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: './specs',
  // Fails fast without a PWA build (checked at run time, not config load: see the file).
  globalSetup: './harness/global-setup.ts',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  ...(ci ? { workers: 2 } : {}),
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    trace: 'retain-on-failure',
    // Each test pairs a fresh device; service workers are opted in only by the offline spec.
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'iphone-webkit', use: { ...devices['iPhone 15'] } },
    { name: 'pixel-chromium', use: { ...devices['Pixel 7'] } },
  ],
});
