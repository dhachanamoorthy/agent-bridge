import { EventRecorder, isTurnEnd, validateStream } from '@agent-bridge/adapter-testkit';
import type { AgentEvent, AgentSession, Prompt } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { createMockAdapter, selectScenario } from './adapter.js';
import { delay, error, hang, permission, type Scenario, text, tool } from './dsl.js';
import { AsyncQueue } from './queue.js';
import { scenarios } from './scenarios.js';

const prompt = (t: string): Prompt => ({ text: t, context: [] });

async function start(custom: Record<string, Scenario> = {}, timeScale = 0) {
  const adapter = createMockAdapter({ scenarios: custom, timeScale });
  const session = await adapter.start({ cwd: '/work/demo', model: 'mock-fast' });
  const rec = new EventRecorder(session.events);
  return { session, rec };
}

async function runTurn(session: AgentSession, rec: EventRecorder, text: string) {
  const from = rec.events.length;
  await session.send(prompt(text));
  const end = await rec.waitFor(isTurnEnd, { from });
  return rec.events.slice(from, end + 1) as AgentEvent[];
}

const types = (events: AgentEvent[]) => events.map((e) => e.type);
const steps = (...s: ReturnType<typeof text>[]): Scenario => ({ description: 't', steps: () => s });

describe('MockSession', () => {
  it('starts with session.started carrying model and workspace name', async () => {
    const { session, rec } = await start();
    await rec.waitFor(() => true);
    expect(rec.events[0]).toMatchObject({
      type: 'session.started',
      data: { agent: { id: 'mock' }, model: 'mock-fast', workspace: { name: 'demo' } },
    });
    await session.dispose();
  });

  it('hello echoes the prompt and context paths', async () => {
    const { session, rec } = await start();
    await session.send({
      text: 'hi',
      context: [{ ref: { kind: 'file', path: 'README.md' }, content: '# x' }],
    });
    await rec.waitFor(isTurnEnd);
    const said = (rec.events as AgentEvent[])
      .flatMap((e) => (e.type === 'message.delta' ? [e.data.text] : []))
      .join('');
    expect(said).toBe('Hello from the mock agent! You said: "hi". Context: README.md.');
    await session.dispose();
  });

  it('chunks text by chunkSize and reports chunk count as usage', async () => {
    const { session, rec } = await start({ t: steps(text('abcdefg', { chunkSize: 3 })) });
    const turn = await runTurn(session, rec, 't');
    expect(types(turn)).toEqual([
      'status',
      'message.delta',
      'message.delta',
      'message.delta',
      'message.done',
      'status',
    ]);
    expect(turn[4]).toMatchObject({ data: { usage: { outputTokens: 3 } } });
    await session.dispose();
  });

  it('runs tools with running status, input and output', async () => {
    const { session, rec } = await start({
      t: steps(tool('read', 'Read a', { input: { p: 'a' }, output: 'x', status: 'error' })),
    });
    const turn = await runTurn(session, rec, 't');
    expect(types(turn)).toEqual([
      'status',
      'status',
      'tool.call',
      'tool.result',
      'status',
      'status',
    ]);
    expect(turn[1]).toMatchObject({ data: { state: 'running', detail: 'Read a' } });
    expect(turn[2]).toMatchObject({ data: { input: { p: 'a' } } });
    expect(turn[3]).toMatchObject({ data: { status: 'error', output: 'x' } });
    await session.dispose();
  });

  it('a tool without input/output omits those fields', async () => {
    const { session, rec } = await start({ t: steps(delay(5), tool('x', 'X')) });
    const turn = await runTurn(session, rec, 't');
    expect(turn.find((e) => e.type === 'tool.call')?.data).not.toHaveProperty('input');
    expect(turn.find((e) => e.type === 'tool.result')?.data).not.toHaveProperty('output');
    await session.dispose();
  });

  it('runs onDeny steps after a denial', async () => {
    const { session, rec } = await start({ t: steps(permission('Run', 'ls')) });
    await session.send(prompt('t'));
    const i = await rec.waitFor((e) => e.type === 'permission.request');
    await session.respond?.('p1', 'deny');
    const end = await rec.waitFor(isTurnEnd, { from: i });
    const said = (rec.events.slice(i, end) as AgentEvent[])
      .flatMap((e) => (e.type === 'message.delta' ? [e.data.text] : []))
      .join('');
    expect(said).toBe("Okay, I won't do that.");
    await session.dispose();
  });

  it('a non-fatal error ends the turn with status error; the session survives', async () => {
    const { session, rec } = await start();
    const turn = await runTurn(session, rec, 'error');
    expect(turn.at(-1)).toMatchObject({
      type: 'status',
      data: { state: 'error', detail: 'Rate limited (mock)' },
    });
    const next = await runTurn(session, rec, 'hello');
    expect(next.at(-1)).toMatchObject({ data: { state: 'idle' } });
    await session.dispose();
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('a fatal error ends the session with reason error', async () => {
    const { session, rec } = await start();
    await session.send(prompt('crash'));
    await rec.waitForClose();
    expect(rec.events.at(-1)).toMatchObject({
      type: 'session.ended',
      data: { reason: 'error', error: 'Agent process exited (mock)' },
    });
    await session.dispose();
    expect(validateStream(rec.events)).toEqual([]);
    await expect(session.send(prompt('hello'))).rejects.toThrow('session has ended');
  });

  it('a scenario that throws ends the session with reason error', async () => {
    const boom: Scenario = {
      description: 'b',
      steps: () => [tool('', 'invalid: empty tool name')],
    };
    const { session, rec } = await start({ boom });
    await session.send(prompt('boom'));
    await rec.waitForClose();
    expect(rec.events.at(-1)).toMatchObject({ type: 'session.ended', data: { reason: 'error' } });
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('rejects a second send while a turn runs', async () => {
    const { session, rec } = await start();
    await session.send(prompt('hang'));
    await expect(session.send(prompt('hello'))).rejects.toThrow('already running');
    await session.dispose();
    await rec.waitForClose();
  });

  it('interrupt closes open tool calls as cancelled and open messages as done', async () => {
    const slow: Scenario = {
      description: 's',
      steps: () => [text('abcdef', { chunkSize: 1, chunkDelayMs: 1000 })],
    };
    const { session, rec } = await start({ slow }, 1);
    await session.send(prompt('slow'));
    await rec.waitFor((e) => e.type === 'message.delta');
    await session.interrupt?.();
    const end = await rec.waitFor(isTurnEnd);
    expect(rec.events[end]).toMatchObject({ data: { state: 'idle', detail: 'interrupted' } });
    expect(rec.events[end - 1]).toMatchObject({ type: 'message.done', data: { messageId: 'm1' } });

    await session.send(prompt('hang'));
    await rec.waitFor((e) => e.type === 'tool.call');
    await session.interrupt?.();
    await rec.waitFor((e) => e.type === 'tool.result', { from: end });
    expect(rec.events.at(-2)).toMatchObject({ type: 'tool.result', data: { status: 'cancelled' } });
    await session.dispose();
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('hang waits until interrupted; a pending permission is dropped on interrupt', async () => {
    const t: Scenario = { description: 't', steps: () => [hang()] };
    const p: Scenario = { description: 'p', steps: () => [permission('Run', 'ls')] };
    const { session, rec } = await start({ t, p });
    await session.send(prompt('t'));
    await session.interrupt?.();
    await session.send(prompt('p'));
    const i = await rec.waitFor((e) => e.type === 'permission.request');
    await session.interrupt?.();
    await rec.waitFor(isTurnEnd, { from: i });
    await expect(session.respond?.('p1', 'allow')).rejects.toThrow('unknown permission');
    await session.dispose();
  });

  it('sleep and permission reject immediately when already aborted', async () => {
    const a: Scenario = { description: 'a', steps: () => [error('x'), delay(10)] };
    const { session, rec } = await start({ a });
    expect((await runTurn(session, rec, 'a')).at(-1)).toMatchObject({ data: { state: 'error' } });
    await session.dispose();
  });
});

describe('scenarios', () => {
  it.each(Object.keys(scenarios))('%s produces a valid stream', async (name) => {
    const { session, rec } = await start();
    await session.send(prompt(name));
    if (name === 'hang') {
      await rec.waitFor((e) => e.type === 'tool.call');
      await session.interrupt?.();
    }
    for (let i = 0; ; ) {
      i = await rec.waitFor((e) => e.type === 'permission.request' || isTurnEnd(e), { from: i });
      const e = rec.events[i] as AgentEvent;
      if (e.type !== 'permission.request') break;
      await session.respond?.(e.data.requestId, 'allow');
      i++;
    }
    await session.dispose();
    await rec.waitForClose();
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('selectScenario matches the first word case-insensitively, else falls back', () => {
    expect(selectScenario(scenarios, prompt('  Tool-Heavy now'), 'hello')).toBe(
      scenarios['tool-heavy'],
    );
    expect(selectScenario(scenarios, prompt('toString'), 'hello')).toBe(scenarios.hello);
    expect(() => selectScenario({}, prompt('x'), 'nope')).toThrow('unknown default scenario');
  });
});

describe('AsyncQueue', () => {
  it('buffers, delivers to waiting consumers, and ends on close', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    const it = q[Symbol.asyncIterator]();
    expect(await it.next()).toEqual({ value: 1, done: false });
    const waiting = it.next();
    q.push(2);
    expect(await waiting).toEqual({ value: 2, done: false });
    const pending = it.next();
    q.close();
    expect(await pending).toEqual({ value: undefined, done: true });
    expect(q.push(3)).toBe(false);
    expect(q.closed).toBe(true);
  });

  it('allows a single iteration and return() stops it', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    const it = q[Symbol.asyncIterator]();
    expect(() => q[Symbol.asyncIterator]()).toThrow('only once');
    await it.return?.();
    expect(await it.next()).toEqual({ value: undefined, done: true });
  });
});

describe('createMockAdapter', () => {
  it('lists models and reports fresh capability objects', async () => {
    const adapter = createMockAdapter();
    expect((await adapter.listModels?.())?.map((m) => m.id)).toEqual(['mock-1', 'mock-fast']);
    expect(adapter.capabilities()).not.toBe(adapter.capabilities());
  });

  it('uses defaultScenario and falls back to cwd when it has no basename', async () => {
    const adapter = createMockAdapter({ defaultScenario: 'error', timeScale: 0 });
    const session = await adapter.start({ cwd: '/' });
    const rec = new EventRecorder(session.events);
    expect((await runTurn(session, rec, 'whatever')).at(-1)).toMatchObject({
      data: { state: 'error' },
    });
    expect(rec.events[0]).toMatchObject({ data: { model: 'mock-1', workspace: { name: '/' } } });
    await session.dispose();
  });
});
