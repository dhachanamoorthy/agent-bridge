import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ContextError, type ContextService } from '@agent-bridge/context';
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type CommandResult,
  type ContextRef,
  type ProtocolEvent,
  parseAgentEvent,
} from '@agent-bridge/protocol';
import { ServerError } from './errors.js';
import { EventLog } from './event-log.js';
import { type Logger, silentLogger } from './logger.js';

export interface SessionManagerOptions {
  adapters: readonly AgentAdapter[];
  context: ContextService;
  /** Absolute workspace path the agents run in. */
  cwd: string;
  log?: Logger;
  /** Directory for per-session JSONL event logs. Without it, logs live in memory only. */
  logDir?: string;
  /** In-memory events per session. Default 5000. */
  ringCapacity?: number;
  /** How long `dispose` waits for an agent's stream to end before closing the session itself. Default 5 s. */
  disposeTimeoutMs?: number;
  now?: () => number;
}

export type EventListener = (event: ProtocolEvent) => void;

export interface Subscription {
  /** Events with `seq > afterSeq`, to send before any live event. */
  replay: ProtocolEvent[];
  lastSeq: number;
  unsubscribe(): void;
}

interface Managed {
  id: string;
  adapter: AgentAdapter;
  session: AgentSession;
  log: EventLog;
  listeners: Set<EventListener>;
  turnActive: boolean;
  ended: boolean;
  userMessages: number;
  pump: Promise<void>;
}

type AgentInfo = CommandResult<'agents.list'>['agents'][number];

/** True when this event ends a turn (same rule as the adapter contract). */
function isTurnEnd(e: AgentEvent): boolean {
  return (
    e.type === 'session.ended' ||
    (e.type === 'status' && e.data.state !== 'thinking' && e.data.state !== 'running')
  );
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Owns agent sessions: stamps their events into per-session logs (hard rule 4), fans them out to
 * subscribers, records user prompts (adapters do not echo them) and resolves context on the host.
 */
export class SessionManager {
  readonly #opts: SessionManagerOptions;
  readonly #log: Logger;
  readonly #sessions = new Map<string, Managed>();

  constructor(opts: SessionManagerOptions) {
    this.#opts = opts;
    this.#log = opts.log ?? silentLogger;
  }

  async listAgents(): Promise<AgentInfo[]> {
    return Promise.all(
      this.#opts.adapters.map(async (a) => {
        const info: AgentInfo = {
          id: a.id,
          displayName: a.displayName,
          capabilities: a.capabilities(),
        };
        if (a.listModels) info.models = await a.listModels();
        return info;
      }),
    );
  }

  async create(req: {
    agentId: string;
    model?: string | undefined;
    resumeId?: string | undefined;
  }): Promise<string> {
    const adapter = this.#opts.adapters.find((a) => a.id === req.agentId);
    if (!adapter) throw new ServerError('not_found', `unknown agent: ${req.agentId}`);
    if (req.resumeId !== undefined && !adapter.capabilities().resume) {
      throw new ServerError('unsupported', `${adapter.id} cannot resume sessions`);
    }
    let session: AgentSession;
    try {
      session = await adapter.start({
        cwd: this.#opts.cwd,
        ...(req.model !== undefined ? { model: req.model } : {}),
        ...(req.resumeId !== undefined ? { resumeId: req.resumeId } : {}),
      });
    } catch (e) {
      this.#log.error('agent failed to start', { agentId: adapter.id, error: e });
      throw new ServerError('internal', `failed to start ${adapter.id}: ${errorMessage(e)}`);
    }
    const id = randomUUID();
    const logOpts = {
      sessionId: id,
      agentId: adapter.id,
      ...(this.#opts.ringCapacity !== undefined ? { capacity: this.#opts.ringCapacity } : {}),
      ...(this.#opts.logDir ? { file: join(this.#opts.logDir, `${id}.jsonl`) } : {}),
      ...(this.#opts.now ? { now: this.#opts.now } : {}),
    };
    let log: EventLog;
    try {
      log = new EventLog(logOpts);
    } catch (e) {
      // The agent is already running: do not leave its process behind.
      await session.dispose().catch(() => undefined);
      this.#log.error('event log failed to open', { agentId: adapter.id, error: e });
      throw new ServerError('internal', `cannot open the session log: ${errorMessage(e)}`);
    }
    const managed: Managed = {
      id,
      adapter,
      session,
      log,
      listeners: new Set(),
      turnActive: false,
      ended: false,
      userMessages: 0,
      pump: Promise.resolve(),
    };
    this.#sessions.set(id, managed);
    managed.pump = this.#pump(managed);
    this.#log.info('session created', { sessionId: id, agentId: adapter.id });
    return id;
  }

  async send(sessionId: string, text: string, refs: readonly ContextRef[] = []): Promise<void> {
    const m = this.#live(sessionId);
    if (m.turnActive) throw new ServerError('bad_request', 'a turn is already running');
    m.turnActive = true;
    let context: Awaited<ReturnType<ContextService['resolve']>>;
    try {
      context = await this.#opts.context.resolve(refs);
    } catch (e) {
      m.turnActive = false;
      if (e instanceof ContextError) throw new ServerError('bad_request', e.message);
      throw e;
    }
    if (m.ended) throw new ServerError('not_found', 'session has ended');
    const messageId = `user-${++m.userMessages}`;
    this.#append(m, { type: 'message.delta', data: { messageId, role: 'user', text } });
    this.#append(m, { type: 'message.done', data: { messageId } });
    try {
      await m.session.send({ text, context });
    } catch (e) {
      // The prompt is already in the log; a failed turn is recorded as a new event, never a rewrite.
      if (m.turnActive && !m.ended) {
        this.#append(m, { type: 'status', data: { state: 'error', detail: errorMessage(e) } });
      }
      throw new ServerError('bad_request', `agent rejected the prompt: ${errorMessage(e)}`);
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    const m = this.#live(sessionId);
    if (!m.adapter.capabilities().interrupt || !m.session.interrupt) {
      throw new ServerError('unsupported', `${m.adapter.id} cannot be interrupted`);
    }
    await m.session.interrupt();
  }

  async respond(sessionId: string, requestId: string, optionId: string): Promise<void> {
    const m = this.#live(sessionId);
    if (!m.adapter.capabilities().permissions || !m.session.respond) {
      throw new ServerError('unsupported', `${m.adapter.id} does not ask for permissions`);
    }
    try {
      await m.session.respond(requestId, optionId);
    } catch (e) {
      throw new ServerError('not_found', errorMessage(e));
    }
  }

  /**
   * Replay `seq > afterSeq` and register `listener` for later events, atomically (no gap, no duplicate).
   * Works on ended sessions too, so clients can catch up on the end.
   */
  subscribe(sessionId: string, afterSeq: number, listener: EventListener): Subscription {
    const m = this.#sessions.get(sessionId);
    if (!m) throw new ServerError('not_found', `unknown session: ${sessionId}`);
    const replay = m.log.replay(afterSeq);
    m.listeners.add(listener);
    return { replay, lastSeq: m.log.lastSeq, unsubscribe: () => m.listeners.delete(listener) };
  }

  /** Dispose every session and wait for their event streams to finish. */
  async dispose(): Promise<void> {
    await Promise.all(
      [...this.#sessions.values()].map(async (m) => {
        try {
          await m.session.dispose();
        } catch (e) {
          this.#log.warn('session dispose failed', { sessionId: m.id, error: e });
        }
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.#opts.disposeTimeoutMs ?? 5000);
        });
        await Promise.race([m.pump, timeout]);
        clearTimeout(timer);
        if (!m.ended) this.#append(m, { type: 'session.ended', data: { reason: 'disposed' } });
      }),
    );
  }

  #live(sessionId: string): Managed {
    const m = this.#sessions.get(sessionId);
    if (!m) throw new ServerError('not_found', `unknown session: ${sessionId}`);
    if (m.ended) throw new ServerError('not_found', `session has ended: ${sessionId}`);
    return m;
  }

  async #pump(m: Managed): Promise<void> {
    let failure: string | undefined;
    try {
      for await (const raw of m.session.events) {
        const parsed = parseAgentEvent(raw);
        if (parsed.kind !== 'ok') {
          this.#log.warn('dropped invalid agent event', { sessionId: m.id, error: parsed });
          continue;
        }
        if (m.ended) {
          this.#log.warn('dropped event after session.ended', { sessionId: m.id });
          continue;
        }
        this.#append(m, parsed.value);
      }
    } catch (e) {
      failure = errorMessage(e);
      this.#log.error('agent event stream failed', { sessionId: m.id, error: e });
    }
    if (!m.ended) {
      this.#append(m, {
        type: 'session.ended',
        data: { reason: 'error', error: failure ?? 'agent stream ended unexpectedly' },
      });
    }
  }

  #append(m: Managed, event: AgentEvent): void {
    if (isTurnEnd(event)) m.turnActive = false;
    if (event.type === 'session.ended') m.ended = true;
    const stamped = m.log.append(event);
    for (const listener of m.listeners) {
      try {
        listener(stamped);
      } catch (e) {
        this.#log.warn('event listener failed', { sessionId: m.id, error: e });
      }
    }
    if (m.ended) {
      m.log.close();
      this.#log.info('session ended', { sessionId: m.id });
    }
  }
}
