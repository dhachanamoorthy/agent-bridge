import { EventRecorder, isTurnEnd, validateStream } from '@agent-bridge/adapter-testkit';
import type { AgentEvent, AgentSession, EventData } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { createAcpAdapter } from './adapter.js';
import { type FakeAgentOptions, fakeAgent } from './fake-agent.test-helper.js';
import { mapOptions, promptText, stopStatus } from './session.js';
import type { Connector } from './transport.js';

const CWD = '/work/demo';

function setup(opts: FakeAgentOptions = {}, extra: { handshakeTimeoutMs?: number } = {}) {
  const fake = fakeAgent(opts);
  const adapter = createAcpAdapter({
    id: 'fake-acp',
    displayName: 'Fake ACP',
    command: 'unused',
    connect: fake.connect,
    ...extra,
  });
  return { fake, adapter };
}

async function open(opts: FakeAgentOptions = {}) {
  const { fake, adapter } = setup(opts);
  const session = await adapter.start({ cwd: CWD });
  const rec = new EventRecorder(session.events);
  return { fake, session, rec };
}

async function turn(
  session: AgentSession,
  rec: EventRecorder,
  text: string,
): Promise<AgentEvent[]> {
  const from = rec.events.length;
  await session.send({ text, context: [] });
  const end = await rec.waitFor(isTurnEnd, { from, timeoutMs: 2000, what: 'turn end' });
  return rec.events.slice(from, end + 1) as AgentEvent[];
}

describe('pure helpers', () => {
  it('formats context references ahead of the prompt', () => {
    expect(promptText({ text: 'hi', context: [] })).toBe('hi');
    expect(
      promptText({
        text: 'explain',
        context: [
          { ref: { kind: 'file', path: 'a.ts' }, content: 'A' },
          { ref: { kind: 'range', path: 'b.ts', startLine: 2, endLine: 4 }, content: 'B' },
        ],
      }),
    ).toBe(
      '<context path="a.ts">\nA\n</context>\n\n<context path="b.ts:2-4">\nB\n</context>\n\nexplain',
    );
  });

  it('maps stop reasons to turn-end statuses', () => {
    expect(stopStatus('end_turn', false)).toEqual({ state: 'idle' });
    expect(stopStatus('end_turn', true)).toEqual({ state: 'idle', detail: 'interrupted' });
    expect(stopStatus('cancelled', false)).toEqual({ state: 'idle', detail: 'interrupted' });
    expect(stopStatus('max_tokens', false).state).toBe('error');
    expect(stopStatus('max_turn_requests', false).state).toBe('error');
    expect(stopStatus('refusal', false)).toEqual({
      state: 'error',
      detail: 'The agent refused this request',
    });
    expect(stopStatus('something_new' as 'end_turn', false)).toEqual({ state: 'idle' });
  });

  it('maps permission options to our ids, keeping labels, order and decisions', () => {
    const { options, ids } = mapOptions([
      { optionId: 'a', name: 'Allow', kind: 'allow_once' },
      { optionId: 'b', name: ' ', kind: 'allow_always' },
      { optionId: 'c', name: 'No', kind: 'reject_once' },
      { optionId: 'd', name: 'Never', kind: 'reject_always' },
    ]);
    expect(options).toEqual([
      { id: 'o1', label: 'Allow', decision: 'allow' },
      { id: 'o2', label: 'allow always', decision: 'allow' },
      { id: 'o3', label: 'No', decision: 'deny' },
      { id: 'o4', label: 'Never', decision: 'deny' },
    ]);
    expect([...ids]).toEqual([
      ['o1', 'a'],
      ['o2', 'b'],
      ['o3', 'c'],
      ['o4', 'd'],
    ]);
  });
});

describe('adapter options', () => {
  it('rejects a missing id or command and falls back to the id as name', () => {
    expect(() => createAcpAdapter({ id: ' ', displayName: 'x', command: 'y' })).toThrow(/id/);
    expect(() => createAcpAdapter({ id: 'x', displayName: 'x', command: '' })).toThrow(/command/);
    const adapter = createAcpAdapter({
      id: 'x',
      displayName: '',
      command: 'y',
      args: ['--acp'],
      env: { A: '1' },
    });
    expect(adapter.displayName).toBe('x');
    expect(adapter.capabilities()).toMatchObject({
      interrupt: true,
      permissions: true,
      resume: false,
    });
  });
});

describe('handshake', () => {
  it('offers no fs or terminal capabilities (ADR 0009)', async () => {
    const { fake, session } = await open();
    expect(fake.log.initialize[0]).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'agent-bridge' },
    });
    await session.dispose();
  });

  it('explains a sign-in requirement', async () => {
    const { fake, adapter } = setup({ authRequired: true });
    await expect(adapter.start({ cwd: CWD })).rejects.toThrow(/Fake ACP needs you to sign in/);
    expect(fake.log.closed).toBe(1);
  });

  it('refuses another protocol version', async () => {
    const { adapter } = setup({ protocolVersion: 2 });
    await expect(adapter.start({ cwd: CWD })).rejects.toThrow(
      /speaks ACP v2; Agent Bridge needs v1/,
    );
  });

  it('times out an agent that never answers', async () => {
    const { adapter } = setup({ hang: true }, { handshakeTimeoutMs: 50 });
    await expect(adapter.start({ cwd: CWD })).rejects.toThrow(
      /could not start: starting Fake ACP timed out/,
    );
  });

  it('reports an agent that exits during the handshake', async () => {
    const connect: Connector = (cwd) => {
      const t = fakeAgent({ hang: true }).connect(cwd);
      return {
        ...t,
        exited: Promise.resolve('agent exited (code 1): no such flag'),
        close: () => {},
      };
    };
    const adapter = createAcpAdapter({ id: 'x', displayName: 'X', command: 'x', connect });
    await expect(adapter.start({ cwd: CWD })).rejects.toThrow(
      /X could not start: agent exited \(code 1\): no such flag/,
    );
    const silent: Connector = (cwd) => ({
      ...fakeAgent({ hang: true }).connect(cwd),
      exited: Promise.resolve(undefined),
    });
    const quiet = createAcpAdapter({ id: 'y', displayName: 'Y', command: 'y', connect: silent });
    await expect(quiet.start({ cwd: CWD })).rejects.toThrow(/Y could not start: Y exited/);
  });
});

describe('turns', () => {
  it('starts with session.started and streams a simple answer', async () => {
    const { session, rec } = await open();
    const events = await turn(session, rec, 'hello');
    expect(rec.events[0]).toMatchObject({
      type: 'session.started',
      data: { agent: { id: 'fake-acp', displayName: 'Fake ACP' }, workspace: { name: 'demo' } },
    });
    expect(events.map((e) => e.type)).toEqual([
      'status',
      'message.delta',
      'message.delta',
      'message.done',
      'status',
    ]);
    await session.dispose();
    await rec.waitForClose(1000);
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('splits agent messages by id and summarizes edits', async () => {
    const { session, rec } = await open();
    const chunks = await turn(session, rec, 'chunks');
    expect(chunks.filter((e) => e.type === 'message.done')).toHaveLength(2);
    const tool = await turn(session, rec, 'tool');
    expect(tool).toContainEqual({
      type: 'tool.call',
      data: { callId: 'edit-1', name: 'edit', summary: 'Edit src/app.ts' },
    });
    expect(tool).toContainEqual({
      type: 'tool.result',
      data: { callId: 'edit-1', status: 'ok', output: 'Edited src/app.ts' },
    });
    expect(tool).toContainEqual({
      type: 'diff',
      data: {
        path: 'src/app.ts',
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
      },
    });
    await session.dispose();
  });

  it('ends refused and failed turns in error, and the session stays usable', async () => {
    const { session, rec } = await open();
    expect((await turn(session, rec, 'refuse')).at(-1)).toEqual({
      type: 'status',
      data: { state: 'error', detail: 'The agent refused this request' },
    });
    const failed = (await turn(session, rec, 'fail')).at(-1);
    expect(failed).toMatchObject({ type: 'status', data: { state: 'error' } });
    expect((failed as { data: { detail: string } }).data.detail).toMatch(/model overloaded/);
    expect((await turn(session, rec, 'hello')).at(-1)).toEqual({
      type: 'status',
      data: { state: 'idle' },
    });
    await session.dispose();
  });

  it('rejects overlapping turns and sends after the end', async () => {
    const { session } = await open();
    await session.send({ text: 'long', context: [] });
    await expect(session.send({ text: 'hello', context: [] })).rejects.toThrow(/already running/);
    await session.dispose();
    await session.dispose();
    await expect(session.send({ text: 'hello', context: [] })).rejects.toThrow(/ended/);
    await expect(session.respond?.('p1', 'o1')).rejects.toThrow(/unknown permission/);
    await session.interrupt?.();
  });

  it('ends the session with the reason when the agent crashes mid-turn', async () => {
    const { session, rec } = await open();
    await session.send({ text: 'crash', context: [] });
    await rec.waitForClose(2000);
    expect(rec.events.at(-1)).toEqual({
      type: 'session.ended',
      data: { reason: 'error', error: 'fake agent crashed' },
    });
    expect(validateStream(rec.events)).toEqual([]);
  });
});

describe('permissions', () => {
  async function ask() {
    const o = await open();
    const from = o.rec.events.length;
    await o.session.send({ text: 'permission', context: [] });
    const i = await o.rec.waitFor((e) => e.type === 'permission.request', {
      from,
      timeoutMs: 2000,
      what: 'ask',
    });
    const req = o.rec.events[i] as {
      type: 'permission.request';
      data: EventData<'permission.request'>;
    };
    return { ...o, from, req: req.data };
  }

  it('shows the agent options and the relativized command', async () => {
    const { session, req } = await ask();
    expect(req).toEqual({
      requestId: 'p1',
      action: 'Run a command',
      detail: 'Run `ls src`',
      options: [
        { id: 'o1', label: 'Allow once', decision: 'allow' },
        { id: 'o2', label: 'Always allow', decision: 'allow' },
        { id: 'o3', label: 'Reject', decision: 'deny' },
      ],
    });
    await session.dispose();
  });

  it('passes the chosen option back to the agent', async () => {
    const { session, rec, from } = await ask();
    await session.respond?.('p1', 'o3');
    const end = await rec.waitFor(isTurnEnd, { from, timeoutMs: 2000, what: 'end' });
    const events = rec.events.slice(from, end + 1);
    expect(events).toContainEqual({
      type: 'tool.result',
      data: { callId: 'call-1', status: 'error', output: 'denied by user' },
    });
    expect(events).toContainEqual({
      type: 'permission.resolved',
      data: { requestId: 'p1', optionId: 'o3' },
    });
    await expect(session.respond?.('p1', 'o1')).rejects.toThrow(/unknown permission/);
    await session.dispose();
  });

  it('shows a proposed edit as a diff before asking about it, once', async () => {
    const { session, rec } = await open();
    const from = rec.events.length;
    await session.send({ text: 'propose', context: [] });
    const i = await rec.waitFor((e) => e.type === 'permission.request', {
      from,
      timeoutMs: 2000,
      what: 'ask',
    });
    expect(rec.events[i - 1]).toEqual({
      type: 'diff',
      data: {
        path: 'src/app.ts',
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
      },
    });
    expect(rec.events[i]).toMatchObject({
      data: { action: 'Edit a file', detail: 'Edit src/app.ts' },
    });
    await session.respond?.('p1', 'o1');
    const end = await rec.waitFor(isTurnEnd, { from, timeoutMs: 2000, what: 'end' });
    const turn = rec.events.slice(from, end + 1) as AgentEvent[];
    expect(turn.filter((e) => e.type === 'diff')).toHaveLength(1);
    expect(turn).toContainEqual({
      type: 'tool.result',
      data: { callId: 'edit-p', status: 'ok', output: 'Edited src/app.ts' },
    });
    await session.dispose();
    await rec.waitForClose(1000);
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('closes the card when the agent withdraws its request mid-turn', async () => {
    const { session, rec } = await open();
    const events = await turn(session, rec, 'withdraw');
    const i = events.findIndex((e) => e.type === 'permission.request');
    expect(events[i]).toMatchObject({
      data: { requestId: 'p1', action: 'Use a tool', detail: 'Run make' },
    });
    expect(events.slice(i + 1)).toContainEqual({
      type: 'permission.resolved',
      data: { requestId: 'p1' },
    });
    // The turn went on after the withdrawal, and answering now is refused.
    expect(events.at(-1)).toEqual({ type: 'status', data: { state: 'idle' } });
    await expect(session.respond?.('p1', 'o1')).rejects.toThrow(/unknown permission/);
    await session.dispose();
    await rec.waitForClose(1000);
    expect(validateStream(rec.events)).toEqual([]);
  });

  it('rejects an unknown option and keeps the request open', async () => {
    const { session, rec, from } = await ask();
    await expect(session.respond?.('p1', 'nope')).rejects.toThrow(/unknown option/);
    await session.respond?.('p1', 'o1');
    await rec.waitFor(isTurnEnd, { from, timeoutMs: 2000, what: 'end' });
    await session.dispose();
  });

  it('interrupt cancels a pending request and the turn ends interrupted', async () => {
    const { session, rec, from, fake } = await ask();
    await session.interrupt?.();
    const end = await rec.waitFor(isTurnEnd, { from, timeoutMs: 2000, what: 'end' });
    expect(rec.events[end]).toEqual({
      type: 'status',
      data: { state: 'idle', detail: 'interrupted' },
    });
    expect(fake.log.cancels).toBe(1);
    expect(rec.events.slice(from, end)).toContainEqual({
      type: 'permission.resolved',
      data: { requestId: 'p1' },
    });
    expect(rec.events.slice(from, end)).toContainEqual({
      type: 'tool.result',
      data: { callId: 'call-1', status: 'cancelled' },
    });
    await session.dispose();
    await rec.waitForClose(1000);
    expect(validateStream(rec.events)).toEqual([]);
  });
});
