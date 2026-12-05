import { EventRecorder, isTurnEnd, validateStream } from '@agent-bridge/adapter-testkit';
import type { AgentEvent, AgentSession, Prompt } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { createClaudeCodeAdapter } from './adapter.js';
import { fakeQuery } from './fake-query.test-helper.js';
import { promptText } from './session.js';

const prompt = (t: string): Prompt => ({ text: t, context: [] });

async function start(opts: { model?: string; executable?: string } = {}) {
  const fake = fakeQuery();
  const adapter = createClaudeCodeAdapter({
    query: fake.query,
    ...(opts.executable ? { executable: opts.executable } : {}),
  });
  const session = await adapter.start({
    cwd: '/work/demo',
    ...(opts.model ? { model: opts.model } : {}),
  });
  const rec = new EventRecorder(session.events);
  return { session, rec, log: fake.log };
}

async function runTurn(session: AgentSession, rec: EventRecorder, text: string) {
  const from = rec.events.length;
  await session.send(prompt(text));
  const end = await rec.waitFor(isTurnEnd, { from });
  return rec.events.slice(from, end + 1) as AgentEvent[];
}

async function runTurnEnd(rec: EventRecorder, from: number) {
  const end = await rec.waitFor(isTurnEnd, { from });
  return rec.events.slice(from, end + 1) as AgentEvent[];
}

async function finish(session: AgentSession, rec: EventRecorder) {
  await session.dispose();
  await rec.waitForClose(2000);
  expect(validateStream(rec.events)).toEqual([]);
}

describe('createClaudeCodeAdapter', () => {
  it('lists model aliases and reports capabilities', async () => {
    const adapter = createClaudeCodeAdapter({ query: fakeQuery().query });
    expect(adapter.id).toBe('claude-code');
    expect((await adapter.listModels?.())?.map((m) => m.id)).toEqual([
      'default',
      'opus',
      'sonnet',
      'haiku',
    ]);
    expect(adapter.capabilities()).toMatchObject({ interrupt: true, permissions: true });
  });

  it('passes safe SDK options: manual permissions, partial messages, cwd, executable', async () => {
    const { session, rec, log } = await start({ model: 'sonnet', executable: '/bin/claude' });
    expect(log.options[0]).toMatchObject({
      cwd: '/work/demo',
      model: 'sonnet',
      pathToClaudeCodeExecutable: '/bin/claude',
      permissionMode: 'default',
      includePartialMessages: true,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      // Never the project's settings: a repo could pre-approve shell commands (ADR 0010).
      settingSources: ['user'],
    });
    expect(log.options[0]?.systemPrompt).not.toHaveProperty('append');
    expect(log.options[0]?.allowDangerouslySkipPermissions).toBeUndefined();
    expect(typeof log.options[0]?.canUseTool).toBe('function');
    await rec.waitFor(() => true);
    expect(rec.events[0]).toMatchObject({
      type: 'session.started',
      data: { model: 'sonnet', workspace: { name: 'demo' } },
    });
    await finish(session, rec);
  });

  it('omits the model for "default"', async () => {
    const { session, rec, log } = await start({ model: 'default' });
    expect(log.options[0]?.model).toBeUndefined();
    await finish(session, rec);
  });
});

describe('ClaudeCodeSession', () => {
  it('streams text deltas once (the complete copy is not repeated)', async () => {
    const { session, rec } = await start();
    const turn = await runTurn(session, rec, 'hello');
    const text = turn
      .filter((e) => e.type === 'message.delta')
      .map((e) => (e.type === 'message.delta' ? e.data.text : ''))
      .join('');
    expect(text).toBe('Hello from Claude.');
    expect(turn.at(-1)).toMatchObject({ type: 'status', data: { state: 'idle' } });
    await finish(session, rec);
  });

  it('maps tool_use and tool_result to tool cards with a summary and output', async () => {
    const { session, rec } = await start();
    const turn = await runTurn(session, rec, 'tool');
    expect(turn).toContainEqual({
      type: 'tool.call',
      data: { callId: 'tu_1', name: 'Read', summary: 'Read: a.ts', input: { file_path: 'a.ts' } },
    });
    expect(turn).toContainEqual({
      type: 'tool.result',
      data: { callId: 'tu_1', status: 'ok', output: 'export {}' },
    });
    await finish(session, rec);
  });

  it('asks before a shell command and reports a denial as an errored tool', async () => {
    const { session, rec } = await start();
    const from = rec.events.length;
    await session.send(prompt('permission'));
    const i = await rec.waitFor((e) => e.type === 'permission.request', { from });
    expect(rec.events[i]).toMatchObject({
      data: { action: 'Run shell command', detail: 'rm -rf build' },
    });
    await session.respond?.('p1', 'deny');
    const end = await rec.waitFor(isTurnEnd, { from: i });
    const turn = rec.events.slice(i, end + 1) as AgentEvent[];
    expect(turn).toContainEqual({
      type: 'tool.result',
      data: { callId: 'tu_1', status: 'error', output: 'denied' },
    });
    await finish(session, rec);
  });

  it('records the answer, and closes the card when the SDK withdraws its ask', async () => {
    const { session, rec } = await start();
    const from = rec.events.length;
    await session.send(prompt('permission'));
    await rec.waitFor((e) => e.type === 'permission.request', { from });
    await session.respond?.('p1', 'allow');
    const answered = await runTurnEnd(rec, from);
    expect(answered).toContainEqual({
      type: 'permission.resolved',
      data: { requestId: 'p1', optionId: 'allow' },
    });
    const withdrawn = await runTurn(session, rec, 'withdraw');
    expect(withdrawn).toContainEqual({ type: 'permission.resolved', data: { requestId: 'p2' } });
    expect(withdrawn.at(-1)).toEqual({ type: 'status', data: { state: 'idle' } });
    await expect(session.respond?.('p2', 'allow')).rejects.toThrow(/unknown permission/);
    await finish(session, rec);
  });

  it('a failed turn ends with status error and the session stays usable', async () => {
    const { session, rec } = await start();
    const turn = await runTurn(session, rec, 'fail');
    expect(turn.at(-1)).toMatchObject({ data: { state: 'error', detail: 'fake failure' } });
    const next = await runTurn(session, rec, 'hello');
    expect(next.at(-1)).toMatchObject({ data: { state: 'idle' } });
    await finish(session, rec);
  });

  it('interrupt closes the open message and denies a pending permission', async () => {
    const { session, rec, log } = await start();
    const from = rec.events.length;
    await session.send(prompt('permission'));
    await rec.waitFor((e) => e.type === 'permission.request', { from });
    await session.interrupt?.();
    const end = await rec.waitFor(isTurnEnd, { from });
    expect(rec.events[end]).toMatchObject({ data: { state: 'idle', detail: 'interrupted' } });
    expect(log.interrupts).toBe(1);
    await expect(session.respond?.('p1', 'allow')).rejects.toThrow(/unknown/);
    await finish(session, rec);
  });

  it('rejects a second send while a turn runs', async () => {
    const { session, rec } = await start();
    await session.send(prompt('long'));
    await expect(session.send(prompt('hello'))).rejects.toThrow(/already running/);
    await finish(session, rec);
  });

  it('ends the session with an error when the SDK stream throws', async () => {
    const { session, rec } = await start();
    await session.send(prompt('crash'));
    await rec.waitForClose(2000);
    expect(rec.events.at(-1)).toMatchObject({
      type: 'session.ended',
      data: { reason: 'error', error: 'fake crash' },
    });
    expect(validateStream(rec.events)).toEqual([]);
    await expect(session.send(prompt('hello'))).rejects.toThrow();
  });

  it('sends resolved context ahead of the prompt', async () => {
    const { session, rec, log } = await start();
    await runTurn(session, rec, 'hello');
    expect(log.prompts[0]).toBe('hello');
    expect(
      promptText({
        text: 'explain',
        context: [
          { ref: { kind: 'file', path: 'a.ts' }, content: 'A' },
          { ref: { kind: 'range', path: 'b.ts', startLine: 2, endLine: 3 }, content: 'B' },
        ],
      }),
    ).toBe(
      '<context path="a.ts">\nA\n</context>\n\n<context path="b.ts:2-3">\nB\n</context>\n\nexplain',
    );
    await finish(session, rec);
  });
});
