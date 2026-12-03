// Packages out/ (from scripts/build.mjs) into a .vsix in this directory. Everything is bundled, so
// vsce skips dependency resolution. The repository field waits for a public remote.
// `--pre-release` marks the .vsix for the Marketplace pre-release channel (odd minor versions: 0.1.x).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../out/', import.meta.url));
const vsix = fileURLToPath(new URL('../agent-bridge.vsix', import.meta.url));
const preRelease = process.argv.includes('--pre-release') ? ['--pre-release'] : [];
execFileSync(
  'vsce',
  ['package', '--no-dependencies', '--allow-missing-repository', ...preRelease, '--out', vsix],
  { cwd: out, stdio: 'inherit' },
);
