import { mkdir } from 'node:fs/promises';
import type { ContextService, WorkspaceRoot } from '@agent-bridge/context';
import type { AgentAdapter } from '@agent-bridge/protocol';
import {
  type DeviceInfo,
  DeviceRegistry,
  type Logger,
  type RunningServer,
  startServer as realStartServer,
  type ServerOptions,
  SessionManager,
} from '@agent-bridge/server';
import type { AgentEntry } from './agents.js';
import { createDeviceSaver, loadDevices, type SecretStore } from './device-store.js';
import {
  type Candidate,
  type CandidateKind,
  chooseBind,
  type Interfaces,
  isLocalOnly,
  listCandidates,
  pairingLink,
  phoneBaseUrl,
} from './network.js';
import type { Settings } from './settings.js';

export type BridgeState =
  | { status: 'stopped' }
  | { status: 'starting' }
  | {
      status: 'running';
      /** Bound server URL. */
      serverUrl: string;
      /** What the phone opens (pairing links are built on it). */
      phoneUrl: string;
      bindKind: CandidateKind | 'explicit';
      /** Only this computer can open `phoneUrl`. */
      localOnly: boolean;
      agents: { id: string; displayName: string }[];
      devices: DeviceInfo[];
    }
  | { status: 'error'; message: string };

export interface Pairing {
  code: string;
  expiresAt: number;
  link: string;
}

export interface WorkspaceInfo {
  trusted: boolean;
  roots: WorkspaceRoot[];
}

export interface BridgeDeps {
  settings(): Settings;
  workspace(): WorkspaceInfo;
  secrets: SecretStore;
  /** Bundled agents after `selectAgents`. */
  agents(): AgentEntry[];
  loadAgent(entry: AgentEntry): Promise<AgentAdapter>;
  createContext(roots: readonly WorkspaceRoot[]): Promise<ContextService>;
  interfaces(): Interfaces;
  /** Built PWA. */
  staticDir: string;
  /** Per-session JSONL event logs; in memory only when absent. */
  logDir?: string;
  log: Logger;
  startServer?: (opts: ServerOptions) => Promise<RunningServer>;
}

/** A refusal the user can act on (shown as-is). */
export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

interface Running {
  server: RunningServer;
  sessions: SessionManager;
  devices: DeviceRegistry;
  flush(): Promise<void>;
  phoneUrl: string;
  bindKind: CandidateKind | 'explicit';
  agents: { id: string; displayName: string }[];
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Owns one running server: binding, pairing, devices, agents. VS Code specifics are injected, so the
 * whole lifecycle is testable without an editor. `start`/`stop` are serialized.
 */
export class Bridge {
  readonly #deps: BridgeDeps;
  readonly #listeners = new Set<(state: BridgeState) => void>();
  #state: BridgeState = { status: 'stopped' };
  #running: Running | undefined;
  #op: Promise<unknown> = Promise.resolve();

  constructor(deps: BridgeDeps) {
    this.#deps = deps;
  }

  get state(): BridgeState {
    return this.#state;
  }

  onDidChange(listener: (state: BridgeState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Start (no-op when running). Rejects with `BridgeError` for refusals the user can fix. */
  start(): Promise<void> {
    return this.#serial(async () => {
      if (this.#running) return;
      this.#set({ status: 'starting' });
      try {
        this.#running = await this.#start();
        this.#set(this.#runningState());
      } catch (e) {
        this.#set({ status: 'error', message: message(e) });
        throw e;
      }
    });
  }

  stop(): Promise<void> {
    return this.#serial(async () => {
      const running = this.#running;
      this.#running = undefined;
      if (running) await this.#shutdown(running);
      this.#set({ status: 'stopped' });
    });
  }

  /** A fresh one-time code and the link/QR target for it. */
  createPairing(): Pairing {
    const running = this.#requireRunning();
    const { code, expiresAt } = running.devices.createPairingCode();
    return { code, expiresAt, link: pairingLink(running.phoneUrl, code) };
  }

  revoke(deviceId: string): boolean {
    return this.#requireRunning().devices.revoke(deviceId);
  }

  revokeAll(): void {
    this.#requireRunning().devices.revokeAll();
  }

  /** Stop and wait for pending secret writes. */
  async dispose(): Promise<void> {
    await this.stop();
    this.#listeners.clear();
  }

  #requireRunning(): Running {
    if (!this.#running) throw new BridgeError('Agent Bridge is not running.');
    return this.#running;
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#op.then(fn, fn);
    this.#op = next.catch(() => undefined);
    return next;
  }

  #set(state: BridgeState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener(state);
  }

  #runningState(): BridgeState {
    const r = this.#running;
    if (!r) return { status: 'stopped' };
    return {
      status: 'running',
      serverUrl: r.server.url,
      phoneUrl: r.phoneUrl,
      bindKind: r.bindKind,
      localOnly: isLocalOnly(r.phoneUrl),
      agents: r.agents,
      devices: r.devices.list(),
    };
  }

  async #start(): Promise<Running> {
    const deps = this.#deps;
    const log = deps.log;
    const settings = deps.settings();
    const workspace = deps.workspace();
    if (!workspace.trusted) {
      throw new BridgeError(
        'Agent Bridge does not run agents in an untrusted workspace. Trust it first.',
      );
    }
    const [cwd] = workspace.roots;
    if (!cwd) throw new BridgeError('Open a folder or workspace first.');

    const candidates: Candidate[] = listCandidates(deps.interfaces());
    const bind = chooseBind(settings.bindAddress, candidates);
    if (!bind.ok) throw new BridgeError(bind.message);

    const entries = deps.agents();
    if (entries.length === 0) {
      throw new BridgeError('No agents are enabled. Check the agentBridge.allowedAgents setting.');
    }
    const loaded = await Promise.all(
      entries.map(async (entry) => {
        try {
          return await deps.loadAgent(entry);
        } catch (e) {
          log.error('agent failed to load', { agentId: entry.id, error: e });
          return undefined;
        }
      }),
    );
    const adapters = loaded.filter((a): a is AgentAdapter => a !== undefined);
    if (adapters.length === 0) throw new BridgeError('No agent could be loaded. See the log.');

    const saver = createDeviceSaver(deps.secrets, log);
    const devices = new DeviceRegistry({
      devices: await loadDevices(deps.secrets, log),
      onChange: (list) => {
        saver.save(list);
        if (this.#running?.devices === devices) this.#set(this.#runningState());
      },
    });

    if (deps.logDir !== undefined) await mkdir(deps.logDir, { recursive: true, mode: 0o700 });
    const context = await deps.createContext(workspace.roots);
    const sessions = new SessionManager({
      adapters,
      context,
      cwd: cwd.path,
      log: log.child({ component: 'sessions' }),
      ...(deps.logDir !== undefined ? { logDir: deps.logDir } : {}),
    });

    const extraHosts = [...settings.hostnames];
    if (settings.pairingUrl) extraHosts.push(new URL(settings.pairingUrl).hostname);
    let server: RunningServer;
    try {
      server = await (deps.startServer ?? realStartServer)({
        devices,
        sessions,
        context,
        host: bind.host,
        port: settings.port,
        allowAllInterfaces: settings.allowAllInterfaces,
        hostnames: extraHosts,
        staticDir: deps.staticDir,
        log: log.child({ component: 'server' }),
      });
    } catch (e) {
      await sessions.dispose();
      await saver.flush();
      const code = (e as { code?: unknown }).code;
      if (code === 'EADDRINUSE') {
        throw new BridgeError(
          `Port ${settings.port} is in use. Stop the other server or change agentBridge.port.`,
        );
      }
      if (code === 'EADDRNOTAVAIL') {
        throw new BridgeError(`Cannot bind ${bind.host}: no such address on this machine.`);
      }
      throw new BridgeError(`Agent Bridge could not start: ${message(e)}`);
    }

    const phoneUrl = phoneBaseUrl({
      host: server.host,
      port: server.port,
      pairingUrl: settings.pairingUrl,
      candidates,
    });
    log.info('agent bridge started', { url: server.url, phoneUrl, bind: bind.kind });
    return {
      server,
      sessions,
      devices,
      flush: saver.flush,
      phoneUrl,
      bindKind: bind.kind,
      agents: adapters.map((a) => ({ id: a.id, displayName: a.displayName })),
    };
  }

  async #shutdown(r: Running): Promise<void> {
    try {
      await r.server.close();
    } catch (e) {
      this.#deps.log.warn('server close failed', { error: e });
    }
    await r.sessions.dispose();
    await r.flush();
    this.#deps.log.info('agent bridge stopped');
  }
}
