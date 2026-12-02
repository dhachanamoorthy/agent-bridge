import {
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  Capabilities,
  ModelInfo,
  type Prompt,
  type StartOptions,
} from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { EventRecorder } from './recorder.js';
import { isTurnEnd, validateStream } from './validate.js';

export interface ContractOptions {
  /** Creates a fresh adapter per test. */
  createAdapter: () => AgentAdapter | Promise<AgentAdapter>;
  startOptions?: StartOptions;
  prompts: {
    /** Completes on its own with at least one assistant message and no permission request. */
    simple: string;
    /** Raises at least one `permission.request`. Required when `capabilities().permissions`. */
    permission?: string;
    /** Keeps running until interrupted. Required when `capabilities().interrupt`. */
    long?: string;
  };
  /** Max wait for any single expected event. Default 3000. */
  eventTimeoutMs?: number;
  /** Per-test timeout. Default 10000. */
  testTimeoutMs?: number;
}

interface Harness {
  adapter: AgentAdapter;
  session: AgentSession;
  rec: EventRecorder;
  /** Send a prompt and return the index of the first event that may belong to its turn. */
  send(text: string): Promise<number>;
  /** Wait for the turn that started at `from` to end; returns the turn-end event index. */
  turnEnd(from: number): Promise<number>;
  wait(predicate: (e: AgentEvent) => boolean, from: number, what: string): Promise<number>;
}

function prompt(text: string): Prompt {
  return { text, context: [] };
}

function at(rec: EventRecorder, i: number): AgentEvent {
  // Indexes come from `waitFor`, so the event exists; validity is asserted by validateStream.
  return rec.events[i] as AgentEvent;
}

/**
 * Register the adapter contract suite (docs/architecture.md §6) in the calling test file.
 * A new adapter is accepted when it passes. Every event is checked with `validateStream`.
 */
export function runAdapterContract(name: string, opts: ContractOptions): void {
  const eventTimeoutMs = opts.eventTimeoutMs ?? 3000;
  const testTimeoutMs = opts.testTimeoutMs ?? 10_000;
  const startOptions = opts.startOptions ?? { cwd: process.cwd() };

  async function withSession(fn: (h: Harness) => Promise<void>): Promise<void> {
    const adapter = await opts.createAdapter();
    const session = await adapter.start(startOptions);
    const rec = new EventRecorder(session.events);
    const wait: Harness['wait'] = (predicate, from, what) =>
      rec.waitFor(predicate, { from, timeoutMs: eventTimeoutMs, what });
    const h: Harness = {
      adapter,
      session,
      rec,
      wait,
      async send(text) {
        const from = rec.events.length;
        await session.send(prompt(text));
        return from;
      },
      turnEnd: (from) => wait(isTurnEnd, from, 'turn end'),
    };
    try {
      await fn(h);
    } finally {
      await session.dispose();
    }
    await rec.waitForClose(eventTimeoutMs);
    expect(rec.error).toBeUndefined();
    expect(validateStream(rec.events)).toEqual([]);
  }

  const test = (title: string, fn: (h: Harness) => Promise<void>): void => {
    it(title, () => withSession(fn), testTimeoutMs);
  };

  describe(`adapter contract: ${name}`, () => {
    describe('metadata', () => {
      it('has an id, a display name and valid capabilities', async () => {
        const adapter = await opts.createAdapter();
        expect(adapter.id).not.toBe('');
        expect(adapter.displayName).not.toBe('');
        expect(Capabilities.safeParse(adapter.capabilities()).success).toBe(true);
      });

      it('lists valid models when listModels is present', async () => {
        const adapter = await opts.createAdapter();
        if (!adapter.listModels) return;
        const models = await adapter.listModels();
        for (const m of models) expect(ModelInfo.safeParse(m).success).toBe(true);
      });

      test('session methods match capability flags', async ({ adapter, session }) => {
        const caps = adapter.capabilities();
        expect(typeof session.interrupt === 'function').toBe(caps.interrupt);
        expect(typeof session.respond === 'function').toBe(caps.permissions);
        if (caps.permissions) expect(opts.prompts.permission).toBeTypeOf('string');
        if (caps.interrupt) expect(opts.prompts.long).toBeTypeOf('string');
      });
    });

    describe('lifecycle', () => {
      test('emits session.started first, matching the adapter', async ({ adapter, rec, wait }) => {
        await wait(() => true, 0, 'session.started');
        const first = at(rec, 0);
        expect(first.type).toBe('session.started');
        if (first.type !== 'session.started') return;
        expect(first.data.agent.id).toBe(adapter.id);
        expect(first.data.capabilities).toEqual(adapter.capabilities());
      });

      it(
        'dispose ends the stream with session.ended and is idempotent',
        async () => {
          const adapter = await opts.createAdapter();
          const session = await adapter.start(startOptions);
          const rec = new EventRecorder(session.events);
          await session.dispose();
          await session.dispose();
          await rec.waitForClose(eventTimeoutMs);
          expect(rec.events.at(-1)).toMatchObject({ type: 'session.ended' });
          expect(validateStream(rec.events)).toEqual([]);
          await expect(session.send(prompt(opts.prompts.simple))).rejects.toThrow();
        },
        testTimeoutMs,
      );

      it(
        'dispose during a turn still completes the stream',
        async () => {
          const adapter = await opts.createAdapter();
          const session = await adapter.start(startOptions);
          const rec = new EventRecorder(session.events);
          await session.send(prompt(opts.prompts.long ?? opts.prompts.simple));
          await session.dispose();
          await rec.waitForClose(eventTimeoutMs);
          expect(rec.events.at(-1)).toMatchObject({ type: 'session.ended' });
          expect(validateStream(rec.events)).toEqual([]);
        },
        testTimeoutMs,
      );
    });

    describe('turns', () => {
      test('a simple prompt streams an assistant message and ends the turn', async (h) => {
        const from = await h.send(opts.prompts.simple);
        const end = await h.turnEnd(from);
        expect(at(h.rec, end)).toMatchObject({ type: 'status', data: { state: 'idle' } });
        const turn = h.rec.events.slice(from, end) as AgentEvent[];
        expect(turn.some((e) => e.type === 'message.delta' && e.data.role === 'assistant')).toBe(
          true,
        );
        expect(turn.some((e) => e.type === 'message.done')).toBe(true);
        expect(turn.some((e) => e.type === 'permission.request')).toBe(false);
      });

      test('a session handles consecutive turns', async (h) => {
        await h.turnEnd(await h.send(opts.prompts.simple));
        const second = await h.send(opts.prompts.simple);
        const end = await h.turnEnd(second);
        expect(at(h.rec, end)).toMatchObject({ type: 'status', data: { state: 'idle' } });
      });
    });

    describe.runIf(opts.prompts.permission !== undefined)('permissions', () => {
      const permissionPrompt = opts.prompts.permission ?? '';

      async function firstRequest(h: Harness): Promise<{ index: number; event: AgentEvent }> {
        const from = await h.send(permissionPrompt);
        const index = await h.wait((e) => e.type === 'permission.request', from, 'permission');
        return { index, event: at(h.rec, index) };
      }

      function answer(h: Harness, event: AgentEvent, decision: 'allow' | 'deny'): Promise<void> {
        if (event.type !== 'permission.request' || !h.session.respond) {
          throw new Error('expected a permission.request and respond()');
        }
        const option = event.data.options.find((o) => o.decision === decision);
        if (!option) throw new Error(`request has no ${decision} option`);
        return h.session.respond(event.data.requestId, option.id);
      }

      /** Answer every request with `decision` until the turn ends. */
      async function drain(h: Harness, from: number, decision: 'allow' | 'deny'): Promise<number> {
        let i = from;
        for (;;) {
          i = await h.wait((e) => e.type === 'permission.request' || isTurnEnd(e), i, 'request');
          const event = at(h.rec, i);
          if (isTurnEnd(event)) return i;
          await answer(h, event, decision);
          i++;
        }
      }

      test('a request pauses the turn until answered (allow)', async (h) => {
        const { index, event } = await firstRequest(h);
        await new Promise((r) => setTimeout(r, Math.min(200, eventTimeoutMs / 4)));
        expect(h.rec.events.slice(index + 1).some((e) => isTurnEnd(e as AgentEvent))).toBe(false);
        await answer(h, event, 'allow');
        const end = await drain(h, index + 1, 'allow');
        expect(at(h.rec, end).type).toBe('status');
      });

      test('a denied request still ends the turn', async (h) => {
        const { index, event } = await firstRequest(h);
        await answer(h, event, 'deny');
        const end = await drain(h, index + 1, 'deny');
        expect(at(h.rec, end).type).toBe('status');
      });

      test('respond rejects unknown request or option ids', async (h) => {
        const { event } = await firstRequest(h);
        if (event.type !== 'permission.request' || !h.session.respond)
          throw new Error('no request');
        await expect(h.session.respond('no-such-request', 'x')).rejects.toThrow();
        await expect(h.session.respond(event.data.requestId, 'no-such-option')).rejects.toThrow();
        await answer(h, event, 'deny');
      });
    });

    describe.runIf(opts.prompts.long !== undefined)('interrupt', () => {
      const longPrompt = opts.prompts.long ?? '';

      test('interrupt ends a running turn and the session stays usable', async (h) => {
        const from = await h.send(longPrompt);
        await h.wait((e) => e.type === 'message.delta' || e.type === 'tool.call', from, 'output');
        await h.session.interrupt?.();
        const end = await h.turnEnd(from);
        expect(at(h.rec, end).type).toBe('status');
        const next = await h.send(opts.prompts.simple);
        expect(at(h.rec, await h.turnEnd(next))).toMatchObject({ data: { state: 'idle' } });
      });

      test('interrupt with no running turn is a no-op', async (h) => {
        await h.session.interrupt?.();
        const from = await h.send(opts.prompts.simple);
        expect(at(h.rec, await h.turnEnd(from))).toMatchObject({ data: { state: 'idle' } });
      });
    });
  });
}
