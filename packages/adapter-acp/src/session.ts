import {
  type AgentEvent,
  type AgentSession,
  type EventData,
  type Prompt,
  parseAgentEvent,
} from '@agent-bridge/protocol';
import {
  type ClientConnection,
  client,
  type PermissionOption,
  PROTOCOL_VERSION,
  RequestError,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type StopReason,
  type ToolKind,
} from '@agentclientprotocol/sdk';
import { AsyncQueue } from './queue.js';
import { clip, relativize, Translator } from './translate.js';
import type { AcpTransport, Connector } from './transport.js';

type EndReason = EventData<'session.ended'>['reason'];
type Status = EventData<'status'>;

/** How long `interrupt` waits for the agent to end the turn after `session/cancel`. */
const INTERRUPT_GRACE_MS = 10_000;

/** `initialize` + `session/new` budget: a first run may download the agent (e.g. via npx). */
const HANDSHAKE_TIMEOUT_MS = 60_000;

/** ACP's `auth_required` error code. */
const AUTH_REQUIRED = -32000;

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const ACTIONS: Partial<Record<ToolKind, string>> = {
  read: 'Read a file',
  edit: 'Edit a file',
  delete: 'Delete a file',
  move: 'Move a file',
  search: 'Search',
  execute: 'Run a command',
  fetch: 'Fetch from the web',
};

interface Pending {
  /** Our option id → the agent's option id. */
  options: Map<string, string>;
  resolve(response: RequestPermissionResponse): void;
}

interface Turn {
  ended: Promise<void>;
  end(): void;
  interrupted: boolean;
}

export interface AcpSessionOptions {
  started: EventData<'session.started'>;
  cwd: string;
  connect: Connector;
  /** Shown in errors, e.g. "Gemini CLI needs you to sign in". */
  displayName: string;
  handshakeTimeoutMs?: number;
}

/** Formats a prompt with its resolved context references (plain text: every ACP agent takes it). */
export function promptText(prompt: Prompt): string {
  if (prompt.context.length === 0) return prompt.text;
  const blocks = prompt.context.map(({ ref, content }) => {
    const where = ref.kind === 'range' ? `${ref.path}:${ref.startLine}-${ref.endLine}` : ref.path;
    return `<context path="${where}">\n${content}\n</context>`;
  });
  return `${blocks.join('\n\n')}\n\n${prompt.text}`;
}

/** The turn-end `status` for a `session/prompt` stop reason. */
export function stopStatus(reason: StopReason, interrupted: boolean): Status {
  if (interrupted || reason === 'cancelled') return { state: 'idle', detail: 'interrupted' };
  switch (reason) {
    case 'end_turn':
      return { state: 'idle' };
    case 'max_tokens':
      return { state: 'error', detail: 'The agent stopped: output token limit reached' };
    case 'max_turn_requests':
      return { state: 'error', detail: 'The agent stopped: request limit for this turn reached' };
    case 'refusal':
      return { state: 'error', detail: 'The agent refused this request' };
    default:
      return { state: 'idle' };
  }
}

/** Our permission options for the agent's, keeping its labels and order. */
export function mapOptions(options: readonly PermissionOption[]): {
  options: EventData<'permission.request'>['options'];
  ids: Map<string, string>;
} {
  const ids = new Map<string, string>();
  const out = options.map((o, i) => {
    const id = `o${i + 1}`;
    ids.set(id, o.optionId);
    const decision = o.kind === 'allow_once' || o.kind === 'allow_always' ? 'allow' : 'deny';
    return { id, label: o.name.trim() || o.kind.replace('_', ' '), decision } as const;
  });
  return { options: out, ids };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * One ACP agent session over its own process. Turn = one `session/prompt` until its response.
 * `session/request_permission` becomes `permission.request` and waits for `respond` (hard rule 7).
 * The client offers no fs or terminal capabilities (ADR 0009).
 */
export class AcpSession implements AgentSession {
  readonly #events = new AsyncQueue<AgentEvent>();
  readonly #pending = new Map<string, Pending>();
  readonly #translator: Translator;
  readonly #cwd: string;
  readonly #transport: AcpTransport;
  readonly #conn: ClientConnection;
  #sessionId = '';
  #turn: Turn | undefined;
  #ended = false;
  #requests = 0;

  /** Spawn the agent, run `initialize` and `session/new`; rejects with a readable reason. */
  static async open(opts: AcpSessionOptions): Promise<AcpSession> {
    const transport = opts.connect(opts.cwd);
    const session = new AcpSession(opts, transport);
    const exited = transport.exited.then((reason) => {
      throw new Error(reason ?? `${opts.displayName} exited`);
    });
    try {
      await withTimeout(
        Promise.race([session.#handshake(), exited]),
        opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS,
        `starting ${opts.displayName}`,
      );
    } catch (e) {
      session.#close();
      if (e instanceof RequestError && e.code === AUTH_REQUIRED) {
        throw new Error(
          `${opts.displayName} needs you to sign in: run it once in a terminal, then try again`,
        );
      }
      throw new Error(`${opts.displayName} could not start: ${message(e)}`);
    }
    exited.catch((e: unknown) => session.#end('error', message(e)));
    session.#emit({ type: 'session.started', data: opts.started });
    return session;
  }

  private constructor(opts: AcpSessionOptions, transport: AcpTransport) {
    this.#cwd = opts.cwd;
    this.#translator = new Translator(opts.cwd);
    this.#transport = transport;
    const app = client({ name: 'agent-bridge' })
      .onNotification('session/update', ({ params }) => this.#onUpdate(params))
      .onRequest('session/request_permission', ({ params, signal }) => this.#ask(params, signal));
    const target = transport.target;
    this.#conn = 'readable' in target ? app.connect(target) : app.connect(target);
  }

  get events(): AsyncIterable<AgentEvent> {
    return this.#events;
  }

  send(prompt: Prompt): Promise<void> {
    if (this.#ended) return Promise.reject(new Error('session has ended'));
    if (this.#turn) return Promise.reject(new Error('a turn is already running'));
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const turn: Turn = { ended, end, interrupted: false };
    this.#turn = turn;
    this.#emit({ type: 'status', data: { state: 'thinking' } });
    this.#conn.agent
      .request('session/prompt', {
        sessionId: this.#sessionId,
        prompt: [{ type: 'text', text: promptText(prompt) }],
      })
      .then(
        (res) => {
          if (this.#turn === turn) this.#finishTurn(stopStatus(res.stopReason, turn.interrupted));
        },
        (e: unknown) => {
          if (this.#turn !== turn) return;
          this.#finishTurn(
            turn.interrupted
              ? { state: 'idle', detail: 'interrupted' }
              : { state: 'error', detail: message(e) || 'The agent reported an error' },
          );
        },
      );
    return Promise.resolve();
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn || this.#ended) return;
    turn.interrupted = true;
    this.#cancelAll();
    try {
      await this.#conn.agent.notify('session/cancel', { sessionId: this.#sessionId });
    } catch {
      // The agent may already be gone; the turn is closed below either way.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, INTERRUPT_GRACE_MS);
    });
    await Promise.race([turn.ended, grace]);
    clearTimeout(timer);
    if (this.#turn === turn) this.#finishTurn({ state: 'idle', detail: 'interrupted' });
  }

  respond(requestId: string, optionId: string): Promise<void> {
    const pending = this.#pending.get(requestId);
    if (!pending) return Promise.reject(new Error(`unknown permission request: ${requestId}`));
    const agentOptionId = pending.options.get(optionId);
    if (agentOptionId === undefined)
      return Promise.reject(new Error(`unknown option: ${optionId}`));
    this.#pending.delete(requestId);
    this.#emit({ type: 'permission.resolved', data: { requestId, optionId } });
    pending.resolve({ outcome: { outcome: 'selected', optionId: agentOptionId } });
    return Promise.resolve();
  }

  async dispose(): Promise<void> {
    if (this.#ended) return;
    await this.interrupt();
    this.#end('disposed');
  }

  // ---- internals ----

  async #handshake(): Promise<void> {
    const init = await this.#conn.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      // Nothing offered: the agent uses its own tools and asks permission (ADR 0009).
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'agent-bridge', title: 'Agent Bridge', version: '0.1.0' },
    });
    if (init.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(
        `it speaks ACP v${String(init.protocolVersion)}; Agent Bridge needs v${PROTOCOL_VERSION}`,
      );
    }
    const created = await this.#conn.agent.request('session/new', {
      cwd: this.#cwd,
      mcpServers: [],
    });
    this.#sessionId = created.sessionId;
  }

  #emit(event: AgentEvent): void {
    if (this.#ended) return;
    const parsed = parseAgentEvent(event);
    // A malformed event is dropped rather than breaking the session (hard rule 3).
    if (parsed.kind === 'ok') this.#events.push(parsed.value);
  }

  #close(): void {
    this.#conn.close();
    this.#transport.close();
  }

  #end(reason: EndReason, error?: string): void {
    if (this.#ended) return;
    this.#cancelAll();
    for (const e of this.#translator.closeOpen()) this.#emit(e);
    if (this.#turn) this.#finishTurn(null);
    this.#emit({ type: 'session.ended', data: error ? { reason, error } : { reason } });
    this.#ended = true;
    this.#events.close();
    this.#close();
  }

  /** Close the running turn: open items first, then the turn-end `status` (unless `null`). */
  #finishTurn(status: Status | null): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#cancelAll();
    for (const e of this.#translator.closeOpen()) this.#emit(e);
    if (status) this.#emit({ type: 'status', data: status });
    this.#turn = undefined;
    turn.end();
  }

  #onUpdate(n: SessionNotification): void {
    // Updates outside a turn (e.g. available commands after session/new) are not shown.
    if (n.sessionId !== this.#sessionId || !this.#turn || this.#ended) return;
    for (const e of this.#translator.translate(n.update)) this.#emit(e);
  }

  #ask(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const turn = this.#turn;
    if (this.#ended || !turn || turn.interrupted || signal.aborted) {
      return Promise.resolve(CANCELLED);
    }
    if (params.sessionId !== this.#sessionId || params.options.length === 0) {
      return Promise.resolve(CANCELLED);
    }
    const call = params.toolCall;
    const known = this.#translator.describe(call.toolCallId);
    const kind = call.kind ?? known?.kind;
    const action = (kind && ACTIONS[kind]) || 'Use a tool';
    const title = call.title ? relativize(call.title, this.#cwd) : known?.summary;
    const detail =
      title ||
      (call.rawInput === undefined
        ? ''
        : clip(relativize(JSON.stringify(call.rawInput), this.#cwd), 2000));
    const { options, ids } = mapOptions(params.options);
    this.#requests += 1;
    const requestId = `p${this.#requests}`;
    return new Promise<RequestPermissionResponse>((resolve) => {
      const onAbort = (): void => {
        // The agent withdrew the request: close the phone's card too.
        if (this.#pending.delete(requestId)) {
          this.#emit({ type: 'permission.resolved', data: { requestId } });
        }
        resolve(CANCELLED);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(requestId, {
        options: ids,
        resolve: (response) => {
          signal.removeEventListener('abort', onAbort);
          resolve(response);
        },
      });
      // A proposed edit is shown before the question about it.
      for (const e of this.#translator.diffs(call)) this.#emit(e);
      this.#emit({ type: 'permission.request', data: { requestId, action, detail, options } });
    });
  }

  /** Answer every open permission request with `cancelled` (ACP requires it on cancel). */
  #cancelAll(): void {
    const pending = [...this.#pending];
    this.#pending.clear();
    for (const [requestId, p] of pending) {
      this.#emit({ type: 'permission.resolved', data: { requestId } });
      p.resolve(CANCELLED);
    }
  }
}
