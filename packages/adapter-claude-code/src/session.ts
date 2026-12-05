import {
  type AgentEvent,
  type AgentSession,
  type EventData,
  type Prompt,
  parseAgentEvent,
} from '@agent-bridge/protocol';
import type {
  CanUseTool,
  Options,
  PermissionResult,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { permissionDetail, toolAction } from './describe.js';
import { AsyncQueue } from './queue.js';
import { Translator } from './translate.js';

/** The part of the SDK's `Query` this adapter uses; the real `query()` result satisfies it. */
export interface QueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  close(): void;
}

/** Same shape as the SDK's `query`, injectable for fixture tests. */
export type QueryFn = (params: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: Options;
}) => QueryHandle;

type EndReason = EventData<'session.ended'>['reason'];

const PERMISSION_OPTIONS = [
  { id: 'allow', label: 'Allow', decision: 'allow' },
  { id: 'deny', label: 'Deny', decision: 'deny' },
] as const;

const DENIED = 'The user denied this from Agent Bridge.';

/** How long `interrupt` waits for the SDK to end the turn before closing it locally. */
const INTERRUPT_GRACE_MS = 10_000;

interface Pending {
  resolve(result: PermissionResult): void;
  input: Record<string, unknown>;
}

interface Turn {
  ended: Promise<void>;
  end(): void;
  interrupted: boolean;
}

export interface ClaudeCodeSessionOptions {
  started: EventData<'session.started'>;
  cwd: string;
  query: QueryFn;
  /** SDK options without the ones this session owns (prompt, canUseTool, cwd). */
  options: Omit<Options, 'canUseTool' | 'cwd'>;
}

/** Formats a prompt with its resolved context references for the model. */
export function promptText(prompt: Prompt): string {
  if (prompt.context.length === 0) return prompt.text;
  const blocks = prompt.context.map(({ ref, content }) => {
    const where = ref.kind === 'range' ? `${ref.path}:${ref.startLine}-${ref.endLine}` : ref.path;
    return `<context path="${where}">\n${content}\n</context>`;
  });
  return `${blocks.join('\n\n')}\n\n${prompt.text}`;
}

/** The turn-end `status` for an SDK `result` (an interrupted turn ends idle, not in error). */
function turnEndStatus(result: SDKResultMessage, interrupted: boolean): EventData<'status'> {
  if (interrupted) return { state: 'idle', detail: 'interrupted' };
  if (result.subtype === 'success' && !result.is_error) return { state: 'idle' };
  const detail =
    result.subtype === 'success'
      ? result.result
      : result.errors.length > 0
        ? result.errors.join('\n')
        : result.subtype;
  return { state: 'error', detail: detail || 'Claude Code reported an error' };
}

/**
 * One Claude Code conversation over the Agent SDK's streaming input. Turn = one `send` until the
 * SDK's `result`. Tool permission asks become `permission.request` and wait for `respond`
 * (hard rule 7: nothing is auto-approved here).
 */
export class ClaudeCodeSession implements AgentSession {
  readonly #events = new AsyncQueue<AgentEvent>();
  readonly #input = new AsyncQueue<SDKUserMessage>();
  readonly #pending = new Map<string, Pending>();
  readonly #translator: Translator;
  readonly #cwd: string;
  readonly #query: QueryHandle;
  #turn: Turn | undefined;
  #ended = false;
  #requests = 0;

  constructor(opts: ClaudeCodeSessionOptions) {
    this.#cwd = opts.cwd;
    this.#translator = new Translator(opts.cwd);
    this.#emit({ type: 'session.started', data: opts.started });
    const canUseTool: CanUseTool = (toolName, input, ctx) =>
      this.#ask(toolName, input, ctx.signal, ctx.title);
    this.#query = opts.query({
      prompt: this.#input,
      options: { ...opts.options, cwd: opts.cwd, canUseTool },
    });
    void this.#pump();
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
    this.#turn = { ended, end, interrupted: false };
    this.#emit({ type: 'status', data: { state: 'thinking' } });
    this.#input.push({
      type: 'user',
      message: { role: 'user', content: promptText(prompt) },
      parent_tool_use_id: null,
    });
    return Promise.resolve();
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn || this.#ended) return;
    turn.interrupted = true;
    this.#denyAll();
    try {
      await this.#query.interrupt();
    } catch {
      // The process may already be gone; the turn is closed below either way.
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
    const option = PERMISSION_OPTIONS.find((o) => o.id === optionId);
    if (!option) return Promise.reject(new Error(`unknown option: ${optionId}`));
    this.#pending.delete(requestId);
    this.#emit({ type: 'permission.resolved', data: { requestId, optionId } });
    pending.resolve(
      option.decision === 'allow'
        ? { behavior: 'allow', updatedInput: pending.input }
        : { behavior: 'deny', message: DENIED },
    );
    return Promise.resolve();
  }

  async dispose(): Promise<void> {
    if (this.#ended) return;
    await this.interrupt();
    this.#end('disposed');
  }

  // ---- internals ----

  #emit(event: AgentEvent): void {
    if (this.#ended) return;
    const parsed = parseAgentEvent(event);
    // A malformed event is dropped rather than breaking the session (hard rule 3).
    if (parsed.kind === 'ok') this.#events.push(parsed.value);
  }

  #end(reason: EndReason, error?: string): void {
    if (this.#ended) return;
    this.#denyAll();
    for (const e of this.#translator.closeOpen()) this.#emit(e);
    if (this.#turn) this.#finishTurn(null);
    this.#emit({ type: 'session.ended', data: error ? { reason, error } : { reason } });
    this.#ended = true;
    this.#events.close();
    this.#input.close();
    try {
      this.#query.close();
    } catch {
      // Already closed.
    }
  }

  /** Close the running turn: open items first, then the turn-end `status` (unless `null`). */
  #finishTurn(status: EventData<'status'> | null): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#denyAll();
    for (const e of this.#translator.closeOpen()) this.#emit(e);
    if (status) this.#emit({ type: 'status', data: status });
    this.#turn = undefined;
    turn.end();
  }

  #onResult(result: SDKResultMessage): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#finishTurn(turnEndStatus(result, turn.interrupted));
  }

  async #pump(): Promise<void> {
    try {
      for await (const msg of this.#query) {
        if (this.#ended) break;
        if (msg.type === 'result') {
          this.#onResult(msg);
          continue;
        }
        if (!this.#turn) continue;
        for (const e of this.#translator.translate(msg)) this.#emit(e);
      }
      this.#end(this.#ended ? 'disposed' : 'error', 'Claude Code exited unexpectedly');
    } catch (err) {
      this.#end('error', err instanceof Error ? err.message : String(err));
    }
  }

  #ask(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    title: string | undefined,
  ): Promise<PermissionResult> {
    if (this.#ended || !this.#turn || this.#turn.interrupted || signal.aborted) {
      return Promise.resolve({ behavior: 'deny', message: DENIED });
    }
    this.#requests += 1;
    const requestId = `p${this.#requests}`;
    return new Promise<PermissionResult>((resolve) => {
      const onAbort = (): void => {
        // The SDK withdrew the ask: close the phone's card too.
        if (this.#pending.delete(requestId)) {
          this.#emit({ type: 'permission.resolved', data: { requestId } });
        }
        resolve({ behavior: 'deny', message: DENIED });
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(requestId, {
        input,
        resolve: (result) => {
          signal.removeEventListener('abort', onAbort);
          resolve(result);
        },
      });
      this.#emit({
        type: 'permission.request',
        data: {
          requestId,
          action: title ?? toolAction(toolName),
          detail: permissionDetail(toolName, input, this.#cwd),
          options: PERMISSION_OPTIONS.map((o) => ({ ...o })),
        },
      });
    });
  }

  #denyAll(): void {
    const pending = [...this.#pending];
    this.#pending.clear();
    for (const [requestId, p] of pending) {
      this.#emit({ type: 'permission.resolved', data: { requestId } });
      p.resolve({ behavior: 'deny', message: DENIED, interrupt: true });
    }
  }
}
