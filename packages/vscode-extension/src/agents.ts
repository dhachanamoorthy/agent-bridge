import type { AdapterModuleSpec } from '@agent-bridge/server';
import type { AcpAgentConfig } from './settings.js';

/** An adapter the extension ships, loaded into a child process per session (hard rule 9). */
export interface AgentEntry extends AdapterModuleSpec {
  /** Must equal the adapter's own `id`. */
  id: string;
  label: string;
}

export interface BundledAgentsOptions {
  /** Path of the `claude` CLI; without it Claude Code is not offered. */
  claudeExecutable?: string;
  /** Offer the scripted mock agent (`agentBridge.enableMockAgent`). */
  mock: boolean;
  /** User-configured ACP agents (`agentBridge.acpAgents`), each run by the generic ACP adapter. */
  acp?: readonly AcpAgentConfig[];
}

/** Adapters bundled in `dist/adapters/` (see scripts/build.mjs) that can run on this machine. */
export function bundledAgents(distDir: string, opts: BundledAgentsOptions): AgentEntry[] {
  const entries: AgentEntry[] = [];
  if (opts.claudeExecutable) {
    entries.push({
      id: 'claude-code',
      label: 'Claude Code',
      module: `${distDir}/adapters/claude-code.mjs`,
      exportName: 'createClaudeCodeAdapter',
      options: { executable: opts.claudeExecutable },
    });
  }
  for (const a of opts.acp ?? []) {
    entries.push({
      id: a.id,
      label: a.name,
      module: `${distDir}/adapters/acp.mjs`,
      exportName: 'createAcpAdapter',
      options: {
        id: a.id,
        displayName: a.name,
        command: a.command,
        args: a.args,
        ...(a.env ? { env: a.env } : {}),
      },
    });
  }
  if (opts.mock) {
    entries.push({
      id: 'mock',
      label: 'Mock agent (scripted demo)',
      module: `${distDir}/adapters/mock.mjs`,
      exportName: 'createMockAdapter',
    });
  }
  return entries;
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
