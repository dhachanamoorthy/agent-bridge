// `pnpm test:vscode`: runs out-test/*.test.cjs inside a downloaded VS Code against the built out/ extension.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@vscode/test-cli';

// VS Code's IPC socket lives in the user-data dir; a deep checkout exceeds the 103-char socket limit.
const userData = mkdtempSync(join(tmpdir(), 'abvt-'));

export default defineConfig({
  files: 'out-test/**/*.test.cjs',
  extensionDevelopmentPath: './out',
  workspaceFolder: './test/fixture/workspace',
  launchArgs: ['--disable-extensions', '--disable-workspace-trust', `--user-data-dir=${userData}`],
  mocha: { ui: 'bdd', timeout: 60_000 },
});
