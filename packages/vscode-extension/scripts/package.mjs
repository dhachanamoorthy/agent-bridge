// Packages out/ (from scripts/build.mjs) into a .vsix in this directory. Everything is bundled, so
// vsce skips dependency resolution. The repository field waits for a public remote (Phase 7).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../out/', import.meta.url));
const vsix = fileURLToPath(new URL('../agent-bridge.vsix', import.meta.url));
execFileSync(
  'vsce',
  ['package', '--no-dependencies', '--allow-missing-repository', '--out', vsix],
  { cwd: out, stdio: 'inherit' },
);
