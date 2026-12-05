import type { AdapterModuleSpec } from '@agent-bridge/server';
import type { AcpAgentConfig } from './settings.js';

/** An adapter the extension ships, loaded into a child process per session (hard rule 9). */
export interface AgentEntry extends AdapterModuleSpec {
  /** Must equal the adapter's own `id`. */
  id: string;
  label: string;
  /** The worker gets the extension host's whole environment (user-configured agents need their keys). */
  inheritEnv?: boolean;
  /** Start budget for the worker; longer than the default when the agent may download first. */
  startTimeoutMs?: number;
}

/** ACP handshake budget is 60 s (first `npx` download); the worker gets a little more. */
const ACP_START_TIMEOUT_MS = 75_000;

/**
 * Environment for an agent's worker. Built-in agents get only the server's minimal set; an entry
 * with `inheritEnv` gets every string variable of the host. Inside VS Code the worker also needs
 * `ELECTRON_RUN_AS_NODE` (the ACP adapter strips it again before spawning the agent).
 */
export function workerEnv(
  entry: Pick<AgentEntry, 'inheritEnv'>,
  hostEnv: NodeJS.ProcessEnv,
  electron: boolean,
): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  if (entry.inheritEnv) {
    for (const [k, v] of Object.entries(hostEnv)) if (typeof v === 'string') env[k] = v;
  }
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';
  return Object.keys(env).length > 0 ? env : undefined;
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
      inheritEnv: true,
      startTimeoutMs: ACP_START_TIMEOUT_MS,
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
