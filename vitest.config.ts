import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      // worker.ts runs only inside forked agent processes (exercised by child/adapter.integration.test.ts).
      // main.tsx and sw/sw.ts only bind browser/worker globals (covered by Phase 5 E2E).
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/index.ts',
        'packages/server/src/child/worker.ts',
        'packages/pwa/src/main.tsx',
        'packages/pwa/src/sw/sw.ts',
      ],
      thresholds: {
        lines: 75,
        functions: 75,
        branches: 70,
        statements: 75,
        'packages/protocol/src/**': { lines: 90, functions: 90, branches: 90, statements: 90 },
        'packages/context/src/**': { lines: 90, functions: 90, branches: 90, statements: 90 },
        'packages/pwa/src/state/**': { lines: 90, functions: 90, branches: 90, statements: 90 },
        'packages/server/src/{auth,event-log,logger,rate-limit,network}.ts': {
          lines: 90,
          functions: 90,
          branches: 90,
          statements: 90,
        },
      },
    },
  },
});
