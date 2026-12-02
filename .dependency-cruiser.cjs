/**
 * Package boundary rules (docs/architecture.md §8). Enforced in `pnpm check`.
 * "only" rules: a package may import other workspace packages only from its allow-list.
 */
const pkg = (name) => `^packages/${name}/`;
const TEST = '\\.test\\.tsx?$';
const onlyMay = (from, allowed, comment, { tests = false } = {}) => ({
  name: `${from}${tests ? '-test' : ''}-boundary`,
  comment,
  severity: 'error',
  from: tests ? { path: `${pkg(from)}.*${TEST}` } : { path: pkg(from) },
  to: { path: `^packages/(?!(${[from, ...allowed].join('|')})/)[^/]+/` },
});

module.exports = {
  forbidden: [
    onlyMay('protocol', [], 'protocol depends on no other package'),
    onlyMay('context', ['protocol'], 'context may import only protocol'),
    {
      ...onlyMay('server', ['protocol', 'context'], 'server may import only protocol and context'),
      from: { path: pkg('server'), pathNot: TEST },
    },
    onlyMay(
      'server',
      ['protocol', 'context', 'adapter-mock', 'adapter-testkit'],
      'server tests may additionally drive the mock adapter and the testkit',
      { tests: true },
    ),
    onlyMay('pwa', ['protocol'], 'pwa may import only protocol — never server or adapters'),
    onlyMay('adapter-testkit', ['protocol'], 'testkit may import only protocol'),
    {
      name: 'adapter-boundary',
      comment: 'adapter source may import only protocol (never another adapter, server or pwa)',
      severity: 'error',
      from: { path: '^packages/(adapter-(?!testkit)[^/]+)/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^packages/', pathNot: '^packages/(protocol|$1)/' },
    },
    {
      name: 'adapter-test-boundary',
      comment: 'adapter tests may additionally import adapter-testkit',
      severity: 'error',
      from: { path: '^packages/(adapter-(?!testkit)[^/]+)/.*\\.test\\.tsx?$' },
      to: { path: '^packages/', pathNot: '^packages/(protocol|adapter-testkit|$1)/' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-test-imports-in-src',
      severity: 'error',
      from: { pathNot: '\\.test\\.tsx?$' },
      to: { path: '\\.test\\.tsx?$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|coverage|node_modules)/' },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
    },
  },
};
