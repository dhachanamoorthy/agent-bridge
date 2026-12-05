import type { LogLevel } from '@agent-bridge/server';

/** One `agentBridge.acpAgents` entry: an agent that speaks ACP on stdio (ADR 0009). */
export interface AcpAgentConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** Ids of the agents this extension ships; an ACP entry cannot take them. */
const RESERVED_IDS: readonly string[] = ['claude-code', 'mock'];
const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** `agentBridge.*` settings, validated. Contributed in package.json `contributes.configuration`. */
export interface Settings {
  /** Fixed by default so the phone's origin (and its stored token) survives restarts. */
  port: number;
  /** `auto` (Tailscale, else loopback), `loopback`, `tailscale`, `lan`, or an IP address. */
  bindAddress: string;
  /** Opt-in to bind a wildcard or public address (hard rule 6). */
  allowAllInterfaces: boolean;
  /** Extra names the server answers to, e.g. a Tailscale MagicDNS name. */
  hostnames: string[];
  /** Base URL the phone opens instead of the bound address, e.g. a `tailscale serve` https URL. */
  pairingUrl?: string;
  /** Agent offered first. */
  defaultAgent?: string;
  /** Agents to load; empty = all bundled agents. */
  allowedAgents: string[];
  logLevel: LogLevel;
  /** Start the server when VS Code opens a trusted workspace. */
  autoStart: boolean;
  /** Explicit `claude` executable; empty = search PATH and install locations. */
  claudeCodePath?: string;
  /** Offer the scripted mock agent (demos, tests). */
  enableMockAgent: boolean;
  /** User-configured ACP agents (machine scope: a workspace cannot add one). */
  acpAgents: AcpAgentConfig[];
}

export const DEFAULT_PORT = 7420;
const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

/** Reads one setting (`vscode.workspace.getConfiguration('agentBridge').get`). */
export type SettingGetter = (key: string) => unknown;

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim());
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** `http(s)://host[:port]` without a trailing slash, or undefined when not a usable base URL. */
export function normalizeBaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Valid, uniquely named ACP agent entries; anything malformed is dropped. */
export function readAcpAgents(value: unknown): AcpAgentConfig[] {
  if (!Array.isArray(value)) return [];
  const out: AcpAgentConfig[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const id = text(item.id);
    const command = text(item.command);
    if (!id || !command || !AGENT_ID.test(id) || RESERVED_IDS.includes(id)) continue;
    if (out.some((a) => a.id === id)) continue;
    const args = Array.isArray(item.args)
      ? item.args.filter((a): a is string => typeof a === 'string')
      : [];
    const env = stringRecord(item.env);
    out.push({ id, name: text(item.name) ?? id, command, args, ...(env ? { env } : {}) });
  }
  return out;
}

export function readSettings(get: SettingGetter): Settings {
  const port = get('port');
  const level = get('logLevel');
  const settings: Settings = {
    port:
      Number.isInteger(port) && (port as number) >= 0 && (port as number) <= 65535
        ? (port as number)
        : DEFAULT_PORT,
    bindAddress: text(get('bindAddress')) ?? 'auto',
    allowAllInterfaces: get('allowAllInterfaces') === true,
    hostnames: strings(get('hostnames')),
    allowedAgents: strings(get('allowedAgents')),
    logLevel: LOG_LEVELS.includes(level as LogLevel) ? (level as LogLevel) : 'info',
    autoStart: get('autoStart') === true,
    enableMockAgent: get('enableMockAgent') === true,
    acpAgents: readAcpAgents(get('acpAgents')),
  };
  const pairingUrl = normalizeBaseUrl(text(get('pairingUrl')));
  if (pairingUrl) settings.pairingUrl = pairingUrl;
  const defaultAgent = text(get('defaultAgent'));
  if (defaultAgent) settings.defaultAgent = defaultAgent;
  const claudeCodePath = text(get('claudeCodePath'));
  if (claudeCodePath) settings.claudeCodePath = claudeCodePath;
  return settings;
}

/**
 * Whether a configuration change should offer a server restart. Log level and auto-start apply
 * without one; a `defaultAgent` the extension is writing itself (Choose Default Agent, which restarts
 * on its own) must not prompt for a second restart.
 */
export function offerRestart(
  affects: (section: string) => boolean,
  writingDefaultAgent: boolean,
): boolean {
  if (!affects('agentBridge')) return false;
  if (affects('agentBridge.logLevel') || affects('agentBridge.autoStart')) return false;
  if (writingDefaultAgent && affects('agentBridge.defaultAgent')) return false;
  return true;
}
