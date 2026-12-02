import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { PWA_DIST } from './harness/host.js';

// The specs serve the built PWA; build it first (`pnpm test:e2e` does).
if (!existsSync(`${PWA_DIST}/index.html`)) {
  throw new Error(`PWA build missing at ${PWA_DIST}: run pnpm --filter @agent-bridge/pwa build`);
}

const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: './specs',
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
