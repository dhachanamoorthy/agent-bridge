import type { AdapterModuleSpec } from '@agent-bridge/server';

/** An adapter the extension ships, loaded into a child process per session (hard rule 9). */
export interface AgentEntry extends AdapterModuleSpec {
  /** Must equal the adapter's own `id`. */
  id: string;
  label: string;
}

/**
 * Adapters bundled in `dist/adapters/` (see scripts/build.mjs). The Claude Code adapter joins in
 * Phase 7; until then the mock agent lets a phone be paired and tried end to end.
 */
export function bundledAgents(distDir: string): AgentEntry[] {
  return [
    {
      id: 'mock',
      label: 'Mock agent (scripted demo)',
      module: `${distDir}/adapters/mock.mjs`,
      exportName: 'createMockAdapter',
    },
  ];
}

/** Apply `allowedAgents` (empty = all) and put `defaultAgent` first. */
export function selectAgents(
  entries: readonly AgentEntry[],
  allowed: readonly string[],
  defaultAgent?: string,
): AgentEntry[] {
  const picked =
    allowed.length === 0 ? [...entries] : entries.filter((e) => allowed.includes(e.id));
  const i = picked.findIndex((e) => e.id === defaultAgent);
  if (i > 0) picked.unshift(...picked.splice(i, 1));
  return picked;
}
