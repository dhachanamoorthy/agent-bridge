import { createMockAdapter, permission, text } from '@agent-bridge/adapter-mock';
import { ContextError, type ContextService } from '@agent-bridge/context';
import type { AgentAdapter, AgentEvent, AgentSession, ProtocolEvent } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { ServerError } from './errors.js';
import { SessionManager } from './sessions.js';

const context: ContextService = {
  async resolve(refs) {
    return refs.map((ref) => {
      if (ref.path.startsWith('secret'))
        throw new ContextError('ignored', `path is ignored: ${ref.path}`);
      if (ref.path === 'boom') throw new Error('disk on fire');
      return { ref, content: `content of ${ref.path}` };
    });
  },
  search: async () => [],
};

function manager(adapters: AgentAdapter[] = [createMockAdapter({ timeScale: 0 })]) {
  return new SessionManager({
    adapters,
    context,
    cwd: '/work/demo',
    now: () => 1,
    disposeTimeoutMs: 50,
  });
}

/** Collect live events and resolve when `until` matches. */
function watch(m: SessionManager, sessionId: string, afterSeq = 0) {
  const events: ProtocolEvent[] = [];
  const waiters: { pred: (e: ProtocolEvent) => boolean; resolve: () => void }[] = [];
  const sub = m.subscribe(sessionId, afterSeq, (e) => {
    events.push(e);
    for (const w of waiters.filter((w) => w.pred(e))) w.resolve();
  });
  events.push(...sub.replay);
  return {
    events,
    sub,
    until: (pred: (e: ProtocolEvent) => boolean) =>
      events.some(pred)
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ pred, resolve })),
  };
}

const idle = (e: ProtocolEvent) => e.type === 'status' && e.data.state === 'idle';

describe('SessionManager', () => {
  it('lists agents with models', async () => {
    const agents = await manager().listAgents();
    expect(agents).toEqual([expect.objectContaining({ id: 'mock', displayName: 'Mock agent' })]);
    expect(agents[0]?.models?.length).toBeGreaterThan(0);
  });

  it('disposes the agent session when its event log cannot be opened', async () => {
    let disposed = false;
    const base = createMockAdapter({ timeScale: 0 });
    const adapter: AgentAdapter = {
      ...base,
      async start(opts) {
        const session = await base.start(opts);
        return {
          ...session,
          events: session.events,
          send: (p) => session.send(p),
          dispose: () => {
            disposed = true;
            return session.dispose();
          },
        };
      },
    };
    const m = new SessionManager({
      adapters: [adapter],
      context,
      cwd: '/work/demo',
      logDir: '/nonexistent/agent-bridge-logs',
    });
    await expect(m.create({ agentId: 'mock' })).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringContaining('session log'),
    });
    expect(disposed).toBe(true);
  });

  it('runs a turn: records the user prompt, resolves context, stamps seq', async () => {
    const m = manager();
    const id = await m.create({ agentId: 'mock', model: 'mock-fast' });
    const w = watch(m, id);
    await m.send(id, 'hello there', [{ kind: 'file', path: 'src/a.ts' }]);
    await w.until(idle);
    const types = w.events.map((e) => e.type);
    expect(types[0]).toBe('session.started');
    expect(w.events[0]).toMatchObject({
      data: { model: 'mock-fast', workspace: { name: 'demo' } },
    });
    expect(w.events.slice(1, 3)).toMatchObject([
      { type: 'message.delta', data: { messageId: 'user-1', role: 'user', text: 'hello there' } },
      { type: 'message.done', data: { messageId: 'user-1' } },
    ]);
    const reply = w.events
      .filter((e) => e.type === 'message.delta' && e.data.role === 'assistant')
      .map((e) => (e.type === 'message.delta' ? e.data.text : ''))
      .join('');
    expect(reply).toContain('Context: src/a.ts');
    expect(w.events.map((e) => e.seq)).toEqual(w.events.map((_, i) => i + 1));
    expect(w.events.every((e) => e.sessionId === id && e.agentId === 'mock')).toBe(true);
    await m.dispose();
  });

  it('replays atomically: a late subscriber sees exactly what an early one saw', async () => {
    const m = manager();
    const id = await m.create({ agentId: 'mock' });
    const early = watch(m, id);
    await m.send(id, 'tool-heavy', []);
    await early.until(idle);
    const late = watch(m, id, 3);
    expect(late.events.map((e) => e.seq)).toEqual(early.events.slice(3).map((e) => e.seq));
    late.sub.unsubscribe();
    await m.send(id, 'hello', []);
    await early.until((e) => idle(e) && e.seq > late.sub.lastSeq);
    expect(late.events).toHaveLength(
      early.events.length - 3 - (early.events.length - late.sub.lastSeq),
    );
    await m.dispose();
  });

  it('rejects a second prompt while a turn runs, and unknown sessions/agents', async () => {
    const m = manager();
    await expect(m.create({ agentId: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(m.create({ agentId: 'mock', resumeId: 'r' })).rejects.toMatchObject({
      code: 'unsupported',
    });
    await expect(m.send('missing', 'x')).rejects.toMatchObject({ code: 'not_found' });
    expect(() => m.subscribe('missing', 0, () => {})).toThrow(ServerError);
    const id = await m.create({ agentId: 'mock' });
    const w = watch(m, id);
    await m.send(id, 'hang', []);
    await expect(m.send(id, 'again', [])).rejects.toMatchObject({ code: 'bad_request' });
    await m.interrupt(id);
    await w.until(idle);
    await m.send(id, 'hello', []);
    await m.dispose();
  });

  it('maps context errors to bad_request without recording the prompt', async () => {
    const m = manager();
    const id = await m.create({ agentId: 'mock' });
    const w = watch(m, id);
    await expect(m.send(id, 'hi', [{ kind: 'file', path: 'secret.env' }])).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringContaining('ignored'),
    });
    await expect(m.send(id, 'hi', [{ kind: 'file', path: 'boom' }])).rejects.toThrow(
      'disk on fire',
    );
    expect(w.events.map((e) => e.type)).toEqual(['session.started']);
    await m.send(id, 'hello', []);
    await m.dispose();
  });

  it('routes permission answers and reports unknown requests', async () => {
    const m = manager([
      createMockAdapter({
        timeScale: 0,
        scenarios: {
          ask: { description: '', steps: () => [permission('Run', 'ls'), text('done')] },
        },
      }),
    ]);
    const id = await m.create({ agentId: 'mock' });
    const w = watch(m, id);
    await m.send(id, 'ask', []);
    await w.until((e) => e.type === 'permission.request');
    const req = w.events.find((e) => e.type === 'permission.request');
    if (req?.type !== 'permission.request') throw new Error('no request');
    await expect(m.respond(id, 'nope', 'allow')).rejects.toMatchObject({ code: 'not_found' });
    await m.respond(id, req.data.requestId, req.data.options[0]?.id ?? '');
    await w.until(idle);
    await m.dispose();
  });

  it('ends the session when the agent crashes, and refuses further prompts', async () => {
    const m = manager();
    const id = await m.create({ agentId: 'mock' });
    const w = watch(m, id);
    await m.send(id, 'crash', []);
    await w.until((e) => e.type === 'session.ended');
    await expect(m.send(id, 'hello')).rejects.toMatchObject({ code: 'not_found' });
    expect(watch(m, id, 0).events.at(-1)?.type).toBe('session.ended');
    await m.dispose();
  });
});

describe('SessionManager with misbehaving adapters', () => {
  const caps = {
    interrupt: false,
    resume: false,
    permissions: false,
    attachments: false,
    diffs: false,
    modelSwitch: false,
  };
  const started: AgentEvent = {
    type: 'session.started',
    data: {
      agent: { id: 'odd', displayName: 'Odd' },
      capabilities: caps,
      workspace: { name: 'w' },
    },
  };

  function adapter(
    session: Partial<AgentSession> & { events: AsyncIterable<AgentEvent> },
  ): AgentAdapter {
    return {
      id: 'odd',
      displayName: 'Odd',
      capabilities: () => caps,
      start: async () => ({ send: async () => {}, dispose: async () => {}, ...session }),
    };
  }

  it('drops invalid events, synthesizes session.ended when the stream stops or throws', async () => {
    const m = manager([
      adapter({
        events: (async function* () {
          yield started;
          yield { type: 'bogus', data: {} } as unknown as AgentEvent;
          throw new Error('stream broke');
        })(),
      }),
    ]);
    const id = await m.create({ agentId: 'odd' });
    const w = watch(m, id);
    await w.until((e) => e.type === 'session.ended');
    expect(w.events.map((e) => e.type)).toEqual(['session.started', 'session.ended']);
    expect(w.events[1]).toMatchObject({ data: { reason: 'error', error: 'stream broke' } });
    await m.dispose();
  });

  it('ignores events after session.ended and reports unsupported operations', async () => {
    const m = manager([
      adapter({
        events: (async function* () {
          yield started;
          yield { type: 'session.ended', data: { reason: 'completed' } };
          yield { type: 'status', data: { state: 'idle' } };
        })(),
      }),
      {
        ...adapter({
          events: (async function* () {
            yield started;
            await new Promise(() => {});
          })(),
          dispose: async () => {
            throw new Error('stuck');
          },
        }),
        id: 'quiet',
      },
    ]);
    const id = await m.create({ agentId: 'odd' });
    const w = watch(m, id);
    await w.until((e) => e.type === 'session.ended');
    await expect(m.interrupt(id)).rejects.toMatchObject({ code: 'not_found' });
    const quiet = await m.create({ agentId: 'quiet' });
    await watch(m, quiet).until((e) => e.type === 'session.started');
    await expect(m.interrupt(quiet)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(m.respond(quiet, 'r', 'o')).rejects.toMatchObject({ code: 'unsupported' });
    expect(watch(m, id).events.map((e) => e.type)).toEqual(['session.started', 'session.ended']);
    expect(watch(m, quiet).events.map((e) => e.type)).toEqual(['session.started']);
    await m.dispose(); // the quiet agent never ends its stream: dispose must still finish
    expect(watch(m, quiet).events.at(-1)).toMatchObject({ data: { reason: 'disposed' } });
  });

  it('records a failed send as status error, and failed starts/disposes', async () => {
    let release = () => {};
    const events = (async function* () {
      yield started;
      await new Promise<void>((r) => (release = r));
    })();
    const m = manager([
      adapter({
        events,
        send: async () => {
          throw new Error('agent busy');
        },
        dispose: async () => {
          release();
          throw new Error('dispose failed');
        },
      }),
      {
        ...adapter({ events: (async function* () {})() }),
        id: 'broken',
        start: () => Promise.reject(new Error('no binary')),
      },
    ]);
    await expect(m.create({ agentId: 'broken' })).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringContaining('no binary'),
    });
    const id = await m.create({ agentId: 'odd' });
    const w = watch(m, id);
    await w.until((e) => e.type === 'session.started');
    w.sub.unsubscribe();
    const throwing = m.subscribe(id, 0, () => {
      throw new Error('listener bug');
    });
    await expect(m.send(id, 'hi')).rejects.toMatchObject({ code: 'bad_request' });
    expect(throwing.replay).toHaveLength(1);
    expect(watch(m, id).events.map((e) => e.type)).toEqual([
      'session.started',
      'message.delta',
      'message.done',
      'status',
    ]);
    await m.dispose();
  });
});
