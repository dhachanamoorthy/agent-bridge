import { type ChildProcess, fork } from 'node:child_process';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type Capabilities,
  type Prompt,
  parseAgentEvent,
  type StartOptions,
} from '@agent-bridge/protocol';
import { type Logger, silentLogger } from '../logger.js';
import { AsyncQueue } from '../queue.js';
import type {
  AdapterDescription,
  AdapterModuleSpec,
  FromWorker,
  SessionMethod,
  ToWorker,
} from './ipc.js';

export interface ChildAdapterOptions extends AdapterModuleSpec {
  /** Worker script. Default: the `worker` module next to this file. */
  workerPath?: string;
  /** Node flags for the worker. Default: a TypeScript loader when the worker is `.ts`, else none. */
  execArgv?: string[];
  /** Extra environment for the agent (e.g. API keys). The rest of the server's env is not inherited. */
  env?: Record<string, string>;
  /** Milliseconds to wait for describe/start/dispose before giving up. Default 15 000. */
  timeoutMs?: number;
  /** Milliseconds to wait for a session to start; for adapters with a slow handshake. Default `timeoutMs`. */
  startTimeoutMs?: number;
  log?: Logger;
}

/** Variables the worker inherits from the server; everything else must be passed via `env`. */
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TEMP', 'TMP'];
const WINDOWS_ENV = ['SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT'];

function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [...BASE_ENV, ...WINDOWS_ENV]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

function defaultWorker(): { path: string; execArgv: string[] } {
  const ext = extname(fileURLToPath(import.meta.url));
  const path = fileURLToPath(new URL(`./worker${ext}`, import.meta.url));
  return { path, execArgv: ext === '.ts' ? ['--import', import.meta.resolve('tsx')] : [] };
}

function spawnWorker(opts: ChildAdapterOptions, cwd: string | undefined): ChildProcess {
  // Only the source layout needs `import.meta`; a bundled host passes `workerPath`.
  const worker = opts.workerPath ? { path: opts.workerPath, execArgv: [] } : defaultWorker();
  const child = fork(worker.path, [], {
    execArgv: opts.execArgv ?? worker.execArgv,
    env: minimalEnv(opts.env),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    serialization: 'json',
    ...(cwd ? { cwd } : {}),
  });
  const log = (opts.log ?? silentLogger).child({ pid: child.pid });
  child.stdout?.on('data', (d: Buffer) => log.debug('agent stdout', { text: d.toString() }));
  child.stderr?.on('data', (d: Buffer) => log.warn('agent stderr', { text: d.toString() }));
  return child;
}

/** Resolve with the first worker message accepted by `pick`; reject on fatal, exit or timeout. */
function waitFor<T>(
  child: ChildProcess,
  timeoutMs: number,
  pick: (msg: FromWorker) => T | undefined,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
    };
    const onMessage = (msg: FromWorker): void => {
      if (msg.t === 'fatal') {
        cleanup();
        reject(new Error(msg.error));
        return;
      }
      const value = pick(msg);
      if (value !== undefined) {
        cleanup();
        resolve(value);
      }
    };
    const onExit = (code: number | null): void => {
      cleanup();
      reject(new Error(`agent process exited (code ${code})`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('agent process timed out'));
    }, timeoutMs);
    child.on('message', onMessage);
    child.on('exit', onExit);
  });
}

function send(child: ChildProcess, msg: ToWorker): void {
  if (child.connected) child.send(msg);
}

function specOf(opts: ChildAdapterOptions): AdapterModuleSpec {
  const spec: AdapterModuleSpec = { module: opts.module };
  if (opts.exportName !== undefined) spec.exportName = opts.exportName;
  if (opts.options !== undefined) spec.options = opts.options;
  return spec;
}

/**
 * An `AgentAdapter` whose sessions each run in their own child process (hard rule 9, ADR 0003).
 * Describes the adapter once by starting a short-lived worker.
 */
export async function loadChildAdapter(opts: ChildAdapterOptions): Promise<AgentAdapter> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const spec = specOf(opts);
  const probe = spawnWorker(opts, undefined);
  let description: AdapterDescription;
  try {
    const described = waitFor(probe, timeoutMs, (m) =>
      m.t === 'described' ? m.description : undefined,
    );
    send(probe, { t: 'describe', spec });
    description = await described;
  } finally {
    probe.kill();
  }

  return {
    id: description.id,
    displayName: description.displayName,
    capabilities: () => ({ ...description.capabilities }),
    ...(description.models
      ? { listModels: () => Promise.resolve(description.models?.map((m) => ({ ...m })) ?? []) }
      : {}),
    async start(startOpts: StartOptions): Promise<AgentSession> {
      const child = spawnWorker(opts, startOpts.cwd);
      const session = new ChildSession(child, description.capabilities, timeoutMs, opts.log);
      try {
        const started = waitFor(child, opts.startTimeoutMs ?? timeoutMs, (m) =>
          m.t === 'started' ? true : undefined,
        );
        send(child, { t: 'start', spec, opts: startOpts });
        await started;
      } catch (e) {
        child.kill('SIGKILL');
        throw e;
      }
      return session;
    },
  };
}

class ChildSession implements AgentSession {
  readonly #child: ChildProcess;
  readonly #queue = new AsyncQueue<AgentEvent>();
  readonly #pending = new Map<number, { resolve(): void; reject(e: Error): void }>();
  readonly #timeoutMs: number;
  readonly #log: Logger;
  #nextId = 1;
  #ended = false;
  #exited = false;
  #disposing: Promise<void> | undefined;
  readonly interrupt?: () => Promise<void>;
  readonly respond?: (requestId: string, optionId: string) => Promise<void>;

  constructor(child: ChildProcess, caps: Capabilities, timeoutMs: number, log = silentLogger) {
    this.#child = child;
    this.#timeoutMs = timeoutMs;
    this.#log = log;
    if (caps.interrupt) this.interrupt = () => this.#call({ method: 'interrupt' });
    if (caps.permissions) {
      this.respond = (requestId, optionId) =>
        this.#call({ method: 'respond', requestId, optionId });
    }
    child.on('message', (msg: FromWorker) => this.#onMessage(msg));
    child.on('exit', (code, signal) => this.#onExit(code, signal));
  }

  get events(): AsyncIterable<AgentEvent> {
    return this.#queue;
  }

  send(prompt: Prompt): Promise<void> {
    return this.#call({ method: 'send', prompt });
  }

  dispose(): Promise<void> {
    this.#disposing ??= this.#dispose();
    return this.#disposing;
  }

  async #dispose(): Promise<void> {
    if (this.#exited) return;
    const exited = new Promise<void>((resolve) => this.#child.once('exit', () => resolve()));
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), this.#timeoutMs);
    try {
      await this.#call({ method: 'dispose' });
    } catch (e) {
      this.#log.warn('agent dispose failed', { error: e });
    }
    if (this.#child.connected) this.#child.disconnect();
    if (!this.#exited) await exited;
    clearTimeout(timer);
  }

  #call(m: SessionMethod): Promise<void> {
    if (this.#exited) return Promise.reject(new Error('agent process has exited'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      send(this.#child, { t: 'call', id, ...m });
    });
  }

  #onMessage(msg: FromWorker): void {
    switch (msg.t) {
      case 'event': {
        const parsed = parseAgentEvent(msg.event);
        if (parsed.kind !== 'ok') {
          this.#log.warn('dropped invalid agent event', { error: parsed });
          return;
        }
        if (parsed.value.type === 'session.ended') this.#ended = true;
        this.#queue.push(parsed.value);
        return;
      }
      case 'end':
        this.#queue.close();
        return;
      case 'result': {
        const p = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.ok) p?.resolve();
        else p?.reject(new Error(msg.error));
        return;
      }
      case 'fatal':
        this.#log.error('agent worker failed', { error: msg.error });
        return;
      default:
        return;
    }
  }

  #onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.#exited = true;
    for (const p of this.#pending.values()) p.reject(new Error('agent process exited'));
    this.#pending.clear();
    if (!this.#ended) {
      this.#ended = true;
      this.#queue.push({
        type: 'session.ended',
        data: { reason: 'error', error: `agent process exited (${signal ?? `code ${code}`})` },
      });
    }
    this.#queue.close();
  }
}
