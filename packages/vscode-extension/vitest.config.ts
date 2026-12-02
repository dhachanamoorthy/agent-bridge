import { defineConfig } from 'vitest/config';

// test/ holds the in-editor suite (mocha, `pnpm test:vscode`); vitest runs only the unit tests.
export default defineConfig({
  test: {
    name: '@agent-bridge/vscode-extension',
    include: ['src/**/*.test.ts'],
  },
});
