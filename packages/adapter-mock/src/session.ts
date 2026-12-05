import {
  type AgentEvent,
  type AgentSession,
  type EventData,
  type Prompt,
  parseAgentEvent,
} from '@agent-bridge/protocol';
import type { Step } from './dsl.js';
import { AsyncQueue } from './queue.js';

type Decision = 'allow' | 'deny';
type EndReason = EventData<'session.ended'>['reason'];

class Aborted extends Error {}
class Fatal extends Error {}
/** Non-fatal scripted error: ends the turn with `status: error`. */
class TurnError extends Error {}

interface PendingPermission {
  optionIds: Map<string, Decision>;
  resolve(decision: Decision): void;
}

export interface MockSessionOptions {
  started: EventData<'session.started'>;
  /** Picks the steps for a prompt. */
  script: (prompt: Prompt) => Step[];
  /** Multiplies every delay; 0 = as fast as possible. */
  timeScale: number;
}

/**
 * Runs scripted turns. Invariants (checked by adapter-testkit): every message and tool call opened in a
 * turn is closed before the turn-end `status`; interrupt/dispose close them as done/cancelled.
 */
export class MockSession implements AgentSession {
  readonly #queue = new AsyncQueue<AgentEvent>();
  readonly #script: MockSessionOptions['script'];
  readonly #timeScale: number;
  readonly #pending = new Map<string, PendingPermission>();
  readonly #openMessages = new Set<string>();
  readonly #openCalls = new Set<string>();
  #turn: { abort: AbortController; done: Promise<void> } | undefined;
  #ended = false;
  #ids = 0;

  constructor(opts: MockSessionOptions) {
    this.#script = opts.script;
    this.#timeScale = opts.timeScale;
    this.#emit({ type: 'session.started', data: opts.started });
  }

  get events(): AsyncIterable<AgentEvent> {
    return this.#queue;
  }

  send(prompt: Prompt): Promise<void> {
    if (this.#ended) return Promise.reject(new Error('session has ended'));
    if (this.#turn) return Promise.reject(new Error('a turn is already running'));
    const abort = new AbortController();
    const steps = this.#script(prompt);
    this.#turn = { abort, done: this.#runTurn(steps, abort.signal) };
    return Promise.resolve();
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    turn.abort.abort();
    await turn.done;
  }

  respond(requestId: string, optionId: string): Promise<void> {
    const pending = this.#pending.get(requestId);
    if (!pending) return Promise.reject(new Error(`unknown permission request: ${requestId}`));
    const decision = pending.optionIds.get(optionId);
    if (!decision) return Promise.reject(new Error(`unknown option: ${optionId}`));
    this.#pending.delete(requestId);
    this.#emit({ type: 'permission.resolved', data: { requestId, optionId } });
    pending.resolve(decision);
    return Promise.resolve();
  }

  async dispose(): Promise<void> {
    await this.interrupt();
    this.#end('disposed');
  }

  // ---- internals ----

  /** Validates before emitting: a scenario that builds an invalid event is a bug, so fail loudly. */
  #emit(event: AgentEvent): void {
    const parsed = parseAgentEvent(event);
    if (parsed.kind !== 'ok') {
      throw new Error(`mock emitted an invalid ${event.type} event: ${JSON.stringify(parsed)}`);
    }
    this.#queue.push(parsed.value);
  }

  #end(reason: EndReason, error?: string): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#emit({ type: 'session.ended', data: error ? { reason, error } : { reason } });
    this.#queue.close();
  }

  #id(prefix: string): string {
    this.#ids += 1;
    return `${prefix}${this.#ids}`;
  }

  async #runTurn(steps: Step[], signal: AbortSignal): Promise<void> {
    let end: EventData<'status'> = { state: 'idle' };
    let fatal: string | undefined;
    try {
      this.#emit({ type: 'status', data: { state: 'thinking' } });
      await this.#runSteps(steps, signal);
    } catch (err) {
      if (err instanceof Fatal) fatal = err.message;
      else if (err instanceof Aborted) end = { state: 'idle', detail: 'interrupted' };
      else if (err instanceof TurnError) end = { state: 'error', detail: err.message };
      else fatal = err instanceof Error ? err.message : String(err);
    } finally {
      this.#closeOpen();
      this.#withdrawAll();
      this.#turn = undefined;
    }
    if (fatal !== undefined) this.#end('error', fatal);
    else this.#emit({ type: 'status', data: end });
  }

  /** Every request still waiting is withdrawn (the turn is over). */
  #withdrawAll(): void {
    for (const requestId of this.#pending.keys()) {
      this.#emit({ type: 'permission.resolved', data: { requestId } });
    }
    this.#pending.clear();
  }

  #closeOpen(): void {
    for (const callId of this.#openCalls) {
      this.#emit({ type: 'tool.result', data: { callId, status: 'cancelled' } });
    }
    for (const messageId of this.#openMessages) {
      this.#emit({ type: 'message.done', data: { messageId } });
    }
    this.#openCalls.clear();
    this.#openMessages.clear();
  }

  async #runSteps(steps: readonly Step[], signal: AbortSignal): Promise<void> {
    for (const step of steps) await this.#runStep(step, signal);
  }

  async #runStep(step: Step, signal: AbortSignal): Promise<void> {
    switch (step.kind) {
      case 'text':
        return this.#streamText(step.text, step.chunkSize, step.chunkDelayMs, signal);
      case 'delay':
        return this.#sleep(step.ms, signal);
      case 'tool':
        return this.#runTool(step, signal);
      case 'permission': {
        const decision = await this.#ask(step, signal);
        return this.#runSteps(decision === 'allow' ? step.onAllow : step.onDeny, signal);
      }
      case 'error':
        throw step.fatal ? new Fatal(step.message) : new TurnError(step.message);
      case 'hang':
        return this.#sleep(Number.POSITIVE_INFINITY, signal);
    }
  }

  async #streamText(
    value: string,
    chunkSize: number,
    chunkDelayMs: number,
    signal: AbortSignal,
  ): Promise<void> {
    const messageId = this.#id('m');
    this.#openMessages.add(messageId);
    let chunks = 0;
    for (let i = 0; i < value.length; i += chunkSize) {
      if (i > 0) await this.#sleep(chunkDelayMs, signal);
      const chunk = value.slice(i, i + chunkSize);
      this.#emit({ type: 'message.delta', data: { messageId, role: 'assistant', text: chunk } });
      chunks += 1;
    }
    this.#openMessages.delete(messageId);
    this.#emit({ type: 'message.done', data: { messageId, usage: { outputTokens: chunks } } });
  }

  async #runTool(step: Extract<Step, { kind: 'tool' }>, signal: AbortSignal): Promise<void> {
    const callId = this.#id('c');
    const call: EventData<'tool.call'> = { callId, name: step.name, summary: step.summary };
    if (step.input !== undefined) call.input = step.input;
    this.#emit({ type: 'status', data: { state: 'running', detail: step.summary } });
    this.#emit({ type: 'tool.call', data: call });
    this.#openCalls.add(callId);
    await this.#sleep(step.durationMs, signal);
    this.#openCalls.delete(callId);
    const result: EventData<'tool.result'> = { callId, status: step.status };
    if (step.output !== undefined) result.output = step.output;
    this.#emit({ type: 'tool.result', data: result });
    this.#emit({ type: 'status', data: { state: 'thinking' } });
  }

  #ask(step: Extract<Step, { kind: 'permission' }>, signal: AbortSignal): Promise<Decision> {
    const requestId = this.#id('p');
    const { action, detail, options } = step;
    return new Promise<Decision>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.#pending.delete(requestId)) {
          this.#emit({ type: 'permission.resolved', data: { requestId } });
        }
        reject(new Aborted());
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(requestId, {
        optionIds: new Map(options.map((o) => [o.id, o.decision])),
        resolve: (decision) => {
          signal.removeEventListener('abort', onAbort);
          resolve(decision);
        },
      });
      this.#emit({ type: 'permission.request', data: { requestId, action, detail, options } });
    });
  }

  /** Scaled sleep; `Infinity` waits for abort. Rejects with `Aborted` when the turn is interrupted. */
  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    const scaled = ms * this.#timeScale;
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Aborted());
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new Aborted());
      };
      const timer = Number.isFinite(scaled)
        ? setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, scaled)
        : undefined;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
