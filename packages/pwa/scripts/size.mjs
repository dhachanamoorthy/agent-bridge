// First-load size budget (docs/architecture.md §10): index.html + every JS/CSS asset, gzipped.
// Run after `pnpm build`: `pnpm size`. Fails when over budget.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = 150;
const dist = new URL('../dist/', import.meta.url);
const files = [
  'index.html',
  ...readdirSync(new URL('assets/', dist))
    .filter((f) => /\.(js|css)$/.test(f))
    .map((f) => `assets/${f}`),
];

let total = 0;
for (const f of files) {
  const gz = gzipSync(readFileSync(new URL(f, dist)), { level: 9 }).length;
  total += gz;
  process.stdout.write(`${(gz / 1024).toFixed(1).padStart(7)} KB  ${f}\n`);
}
const kb = total / 1024;
process.stdout.write(`${kb.toFixed(1).padStart(7)} KB  total (budget ${BUDGET_KB} KB gz)\n`);
if (kb > BUDGET_KB) {
  process.stderr.write(`PWA first load is over budget by ${(kb - BUDGET_KB).toFixed(1)} KB\n`);
  process.exit(1);
}
