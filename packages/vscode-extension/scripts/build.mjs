// Builds the installable extension into `out/` (gitignored):
//   out/package.json            manifest (vsce-valid name, no workspace deps: everything is bundled)
//   out/dist/extension.cjs      extension host entry (vscode external)
//   out/dist/worker.mjs         agent child-process entry (server/src/child/worker.ts, hard rule 9)
//   out/dist/adapters/*.mjs     bundled adapters (mock, claude-code, acp), imported by the worker
//   out/dist/pwa/               the PWA build, served as static files
// `--tests` also bundles test/*.test.ts into out-test/ for `vscode-test`.
// The PWA must be built first (`pnpm --filter @agent-bridge/pwa build`).
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const pkgDir = here('../');
const out = here('../out/');
const pwaDist = here('../../pwa/dist/');
const withTests = process.argv.includes('--tests');

try {
  await stat(`${pwaDist}index.html`);
} catch {
  process.stderr.write('PWA build missing: run `pnpm --filter @agent-bridge/pwa build` first.\n');
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await mkdir(`${out}dist`, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: 'linked',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
  // ws loads these native speed-ups only if present.
  external: ['bufferutil', 'utf-8-validate'],
};

await Promise.all([
  build({
    ...common,
    entryPoints: [`${pkgDir}src/vscode/extension.ts`],
    outfile: `${out}dist/extension.cjs`,
    format: 'cjs',
    external: [...common.external, 'vscode'],
    // The server's source-layout fallback reads import.meta.url; give CJS a real value.
    banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': '__importMetaUrl' },
    logOverride: { 'empty-import-meta': 'silent' },
  }),
  build({
    ...common,
    entryPoints: [`${pkgDir}../server/src/child/worker.ts`],
    outfile: `${out}dist/worker.mjs`,
    format: 'esm',
  }),
  build({
    ...common,
    entryPoints: [`${pkgDir}../adapter-mock/src/index.ts`],
    outfile: `${out}dist/adapters/mock.mjs`,
    format: 'esm',
  }),
  // The Agent SDK's per-platform Claude Code binary is not shipped: the adapter is given the
  // user's own `claude` (src/claude-cli.ts). Its JS (and the SDK's lazily loaded chunks) is bundled.
  build({
    ...common,
    entryPoints: [`${pkgDir}../adapter-claude-code/src/index.ts`],
    outfile: `${out}dist/adapters/claude-code.mjs`,
    format: 'esm',
  }),
  build({
    ...common,
    entryPoints: [`${pkgDir}../adapter-acp/src/index.ts`],
    outfile: `${out}dist/adapters/acp.mjs`,
    format: 'esm',
  }),
]);

// Source maps are not shipped with the PWA.
await cp(pwaDist, `${out}dist/pwa`, { recursive: true, filter: (src) => !src.endsWith('.map') });

const pkg = JSON.parse(await readFile(`${pkgDir}package.json`, 'utf8'));
const { dependencies, devDependencies, scripts, private: _private, type: _type, ...manifest } = pkg;
manifest.name = 'agent-bridge';
await writeFile(`${out}package.json`, `${JSON.stringify(manifest, null, 2)}\n`);
await cp(`${pkgDir}README.md`, `${out}README.md`);
await cp(`${pkgDir}CHANGELOG.md`, `${out}CHANGELOG.md`);
await cp(`${pkgDir}../../LICENSE`, `${out}LICENSE`);
await writeFile(`${out}.vscodeignore`, '**/*.map\n');

if (withTests) {
  const testOut = here('../out-test/');
  await rm(testOut, { recursive: true, force: true });
  const tests = (await readdir(`${pkgDir}test`)).filter((f) => f.endsWith('.test.ts'));
  await build({
    ...common,
    entryPoints: tests.map((f) => `${pkgDir}test/${f}`),
    outdir: testOut,
    outExtension: { '.js': '.cjs' },
    format: 'cjs',
    external: [...common.external, 'vscode', 'mocha'],
  });
}

process.stdout.write(`built ${out}\n`);
