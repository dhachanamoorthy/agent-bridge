import type { LogLevel } from '@agent-bridge/server';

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
  };
  const pairingUrl = normalizeBaseUrl(text(get('pairingUrl')));
  if (pairingUrl) settings.pairingUrl = pairingUrl;
  const defaultAgent = text(get('defaultAgent'));
  if (defaultAgent) settings.defaultAgent = defaultAgent;
  const claudeCodePath = text(get('claudeCodePath'));
  if (claudeCodePath) settings.claudeCodePath = claudeCodePath;
  return settings;
}
