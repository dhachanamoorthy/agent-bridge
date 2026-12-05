import type { EventData, EventType, LooseEnvelope, ProtocolEvent } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import {
  type Action,
  type AppState,
  activeSession,
  capabilitiesOf,
  initialState,
  isBusy,
  reducer,
  type SessionView,
  sessionSubtitle,
  sessionTitle,
} from './reducer.js';
import { createStore } from './store.js';

const caps = {
  interrupt: true,
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};

function ev<T extends EventType>(seq: number, type: T, data: EventData<T>, sessionId = 's1') {
  return {
    v: '0.2.0',
    seq,
    sessionId,
    agentId: 'mock',
    ts: 0,
    type,
    data,
  } as ProtocolEvent;
}

const event = (e: ProtocolEvent): Action => ({ type: 'event', event: e });

function run(actions: Action[], from: AppState = initialState): AppState {
  return actions.reduce(reducer, from);
}

function session(state: AppState, id = 's1'): SessionView {
  const s = state.sessions[id];
  if (!s) throw new Error(`no session ${id}`);
  return s;
}

const started = ev(1, 'session.started', {
  agent: { id: 'mock', displayName: 'Mock' },
  model: 'm1',
  capabilities: caps,
  workspace: { name: 'demo' },
});

/** A full turn: user prompt, thinking, tool, permission, answer, reply, idle. */
const turn: ProtocolEvent[] = [
  started,
  ev(2, 'message.delta', { messageId: 'user-1', role: 'user', text: 'hi' }),
  ev(3, 'message.done', { messageId: 'user-1' }),
  ev(4, 'status', { state: 'thinking' }),
  ev(5, 'tool.call', { callId: 'c1', name: 'read', summary: 'Read a.ts', input: { path: 'a.ts' } }),
  ev(6, 'tool.result', { callId: 'c1', status: 'ok', output: 'x' }),
  ev(7, 'message.delta', { messageId: 'a1', role: 'assistant', text: 'Hel' }),
  ev(8, 'message.delta', { messageId: 'a1', role: 'assistant', text: 'lo' }),
  ev(9, 'message.done', { messageId: 'a1', usage: { outputTokens: 2 } }),
  ev(10, 'status', { state: 'idle' }),
];

describe('reducer: events', () => {
  it('folds a turn into a timeline', () => {
    const s = session(run(turn.map(event)));
    expect(s.lastSeq).toBe(10);
    expect(s.info).toEqual({
      agent: { id: 'mock', displayName: 'Mock' },
      model: 'm1',
      capabilities: caps,
      workspace: { name: 'demo' },
    });
    expect(s.items).toEqual([
      { kind: 'message', id: 'user-1', role: 'user', text: 'hi', done: true, ts: 0 },
      {
        kind: 'tool',
        id: 'c1',
        name: 'read',
        summary: 'Read a.ts',
        input: { path: 'a.ts' },
        result: { callId: 'c1', status: 'ok', output: 'x' },
        ts: 0,
        endTs: 0,
      },
      {
        kind: 'message',
        id: 'a1',
        role: 'assistant',
        text: 'Hello',
        done: true,
        ts: 0,
        usage: { outputTokens: 2 },
      },
    ]);
    expect(s.status).toEqual({ state: 'idle' });
  });

  it('is idempotent: replaying any prefix again changes nothing', () => {
    const once = run(turn.map(event));
    const twice = run([...turn.slice(0, 5), ...turn].map(event));
    expect(twice).toEqual(once);
    expect(reducer(once, event(turn[3] as ProtocolEvent))).toBe(once);
  });

  it('flags a live gap, holds events past it, and accepts them after sync', () => {
    let state = run([event(started)]);
    state = reducer(state, event(ev(3, 'status', { state: 'thinking' })));
    expect(session(state)).toMatchObject({ lastSeq: 1, needsSync: true });
    const held = reducer(state, event(ev(4, 'status', { state: 'running' })));
    expect(held).toBe(state);
    state = run(
      [
        { type: 'sync.started', sessionId: 's1' },
        event(ev(2, 'status', { state: 'thinking' })),
        event(ev(3, 'status', { state: 'running' })),
        { type: 'sync.done', sessionId: 's1' },
      ],
      state,
    );
    expect(session(state)).toMatchObject({
      lastSeq: 3,
      needsSync: false,
      syncing: false,
      missed: 0,
    });
  });

  it('accepts a truncated replay during sync and counts what is missing', () => {
    const state = run([
      { type: 'session.add', sessionId: 's1', agentId: 'mock' },
      { type: 'sync.started', sessionId: 's1' },
      event(ev(40, 'status', { state: 'idle' })),
      event(ev(41, 'message.delta', { messageId: 'a', role: 'assistant', text: 'x' })),
      { type: 'sync.done', sessionId: 's1' },
    ]);
    expect(session(state)).toMatchObject({ lastSeq: 41, missed: 39, syncing: false });
    expect(reducer(state, { type: 'sync.done', sessionId: 's1' })).toBe(state);
  });

  it('creates sessions lazily from events and newest-first ordering', () => {
    const state = run([event(started), event(ev(1, 'status', { state: 'idle' }, 's2'))]);
    expect(state.order).toEqual(['s2', 's1']);
    const gapped = reducer(state, event(ev(5, 'status', { state: 'idle' }, 's3')));
    expect(session(gapped, 's3')).toMatchObject({ lastSeq: 0, needsSync: true });
  });

  it('streams a message with deltas only (no done yet) and ignores done for unknown messages', () => {
    const state = run([
      event(ev(1, 'message.delta', { messageId: 'a', role: 'assistant', text: 'par' })),
      event(ev(2, 'message.done', { messageId: 'zzz' })),
    ]);
    expect(session(state).items).toEqual([
      { kind: 'message', id: 'a', role: 'assistant', text: 'par', done: false, ts: 0 },
    ]);
  });

  it('shows a result whose call is missing, and ignores duplicate call ids', () => {
    const state = run([
      event(ev(1, 'tool.result', { callId: 'c9', status: 'error', summary: 'failed' })),
      event(ev(2, 'tool.call', { callId: 'c9', name: 'late', summary: '' })),
    ]);
    expect(session(state).items).toEqual([
      {
        kind: 'tool',
        id: 'c9',
        name: 'tool',
        summary: 'failed',
        result: { callId: 'c9', status: 'error', summary: 'failed' },
        endTs: 0,
      },
    ]);
    const noSummary = run([event(ev(1, 'tool.result', { callId: 'c', status: 'cancelled' }))]);
    expect(session(noSummary).items[0]).toMatchObject({ summary: '' });
  });

  it('records session.ended and leaves busy state', () => {
    const state = run([
      event(started),
      event(ev(2, 'status', { state: 'running' })),
      event(ev(3, 'session.ended', { reason: 'error', error: 'crash' })),
    ]);
    const s = session(state);
    expect(s.ended).toEqual({ reason: 'error', error: 'crash' });
    expect(isBusy(s)).toBe(false);
  });

  it('keeps reserved diff events for the registry', () => {
    const data = { path: 'a.ts', hunks: [] };
    const s = session(run([event(ev(1, 'diff', data))]));
    expect(s.items).toEqual([{ kind: 'event', id: '1', type: 'diff', data, ts: 0 }]);
  });

  it('handles session.started without a model', () => {
    const { model: _, ...data } = started.data as EventData<'session.started'>;
    const s = session(run([event(ev(1, 'session.started', data))]));
    expect(s.info).not.toHaveProperty('model');
  });
});

describe('reducer: permissions', () => {
  const request = (seq: number, requestId: string) =>
    ev(seq, 'permission.request', {
      requestId,
      action: 'Run shell command',
      detail: 'ls',
      options: [
        { id: 'allow', label: 'Allow', decision: 'allow' },
        { id: 'deny', label: 'Deny', decision: 'deny' },
      ],
    });
  const base = [
    event(started),
    event(ev(2, 'status', { state: 'running' })),
    event(request(3, 'r1')),
  ];

  it('adds a pending card once', () => {
    const state = run([...base, event(request(4, 'r1'))]);
    expect(session(state).items).toEqual([
      expect.objectContaining({ kind: 'permission', id: 'r1', state: 'pending' }),
    ]);
  });

  it('permission.resolved answers a card from any device, or closes a withdrawn one', () => {
    const answered = session(
      run([...base, event(ev(4, 'permission.resolved', { requestId: 'r1', optionId: 'deny' }))]),
    );
    expect(answered.items[0]).toMatchObject({ state: 'answered', answer: 'deny' });
    const withdrawn = session(
      run([...base, event(ev(4, 'permission.resolved', { requestId: 'r1' }))]),
    );
    expect(withdrawn.items[0]).toMatchObject({ state: 'closed' });
    expect(withdrawn.items[0]).not.toHaveProperty('answer');
    // An option the card never offered closes it rather than inventing an answer.
    const odd = session(
      run([...base, event(ev(4, 'permission.resolved', { requestId: 'r1', optionId: 'zzz' }))]),
    );
    expect(odd.items[0]).toMatchObject({ state: 'closed' });
    // A local answer stands; unknown requests are ignored.
    const local = run([
      ...base,
      { type: 'permission.answered', sessionId: 's1', requestId: 'r1', optionId: 'allow' },
      event(ev(4, 'permission.resolved', { requestId: 'r1', optionId: 'allow' })),
      event(ev(5, 'permission.resolved', { requestId: 'nope' })),
    ]);
    expect(session(local).items).toEqual([
      expect.objectContaining({ kind: 'permission', state: 'answered', answer: 'allow' }),
    ]);
  });

  it('records a local answer and ignores later answers or closes', () => {
    const state = run([
      ...base,
      { type: 'permission.answered', sessionId: 's1', requestId: 'r1', optionId: 'allow' },
    ]);
    expect(session(state).items[0]).toMatchObject({ state: 'answered', answer: 'allow' });
    expect(
      reducer(state, {
        type: 'permission.answered',
        sessionId: 's1',
        requestId: 'r1',
        optionId: 'deny',
      }),
    ).toBe(state);
    expect(reducer(state, { type: 'permission.closed', sessionId: 's1', requestId: 'r1' })).toBe(
      state,
    );
    // Turn end with no pending cards leaves items untouched.
    const idle = reducer(state, event(ev(4, 'status', { state: 'idle' })));
    expect(session(idle).items).toBe(session(state).items);
  });

  it('closes pending cards when the turn ends, errors or the session ends', () => {
    for (const end of [
      ev(4, 'status', { state: 'idle' }),
      ev(4, 'status', { state: 'error', detail: 'x' }),
      ev(4, 'session.ended', { reason: 'interrupted' }),
    ]) {
      expect(session(run([...base, event(end)])).items[0]).toMatchObject({ state: 'closed' });
    }
    const running = run([...base, event(ev(4, 'status', { state: 'running' }))]);
    expect(session(running).items[0]).toMatchObject({ state: 'pending' });
  });

  it('closes a card explicitly (answered elsewhere) and ignores unknown targets', () => {
    const state = run([...base, { type: 'permission.closed', sessionId: 's1', requestId: 'r1' }]);
    expect(session(state).items[0]).toMatchObject({ state: 'closed' });
    expect(reducer(state, { type: 'permission.closed', sessionId: 's1', requestId: 'nope' })).toBe(
      state,
    );
    expect(reducer(state, { type: 'permission.closed', sessionId: 'nope', requestId: 'r1' })).toBe(
      state,
    );
  });

  it('closes pending cards when the session is lost', () => {
    const state = run([...base, { type: 'session.lost', sessionId: 's1', message: 'gone' }]);
    expect(session(state)).toMatchObject({ lost: 'gone' });
    expect(session(state).items[0]).toMatchObject({ state: 'closed' });
    expect(isBusy(session(state))).toBe(false);
  });
});

describe('reducer: foreign events', () => {
  const envelope = (seq: number, type: string): LooseEnvelope => ({
    v: '0.9.0',
    seq,
    sessionId: 's1',
    agentId: 'mock',
    ts: 0,
    type,
    data: { hello: 1 },
  });

  it('renders unknown types and only advances seq for invalid ones', () => {
    const state = run([
      { type: 'foreign', envelope: envelope(1, 'agent.mood'), render: true },
      { type: 'foreign', envelope: envelope(2, 'status'), render: false },
    ]);
    const s = session(state);
    expect(s.lastSeq).toBe(2);
    expect(s.items).toEqual([
      { kind: 'event', id: '1', type: 'agent.mood', data: { hello: 1 }, ts: 0 },
    ]);
  });
});

describe('reducer: optimistic prompts', () => {
  const echo = (seq: number, id: string, text: string) =>
    event(ev(seq, 'message.delta', { messageId: id, role: 'user', text }));
  const pending = (localId: string, text: string): Extract<Action, { type: 'prompt.pending' }> => ({
    type: 'prompt.pending',
    sessionId: 's1',
    localId,
    text,
  });

  it('shows a prompt at once and swaps it for the echo, keeping its context', () => {
    const context = [{ kind: 'file' as const, path: 'a.ts' }];
    let state = run([event(started), { ...pending('l1', 'hi'), context }]);
    expect(session(state).items).toEqual([
      {
        kind: 'message',
        id: 'l1',
        role: 'user',
        text: 'hi',
        done: true,
        delivery: 'sending',
        context,
      },
    ]);
    // Same id twice is a no-op.
    expect(reducer(state, pending('l1', 'hi'))).toBe(state);
    state = run(
      [
        echo(2, 'user-1', 'hi'),
        event(ev(3, 'message.delta', { messageId: 'a1', role: 'assistant', text: 'yo' })),
      ],
      state,
    );
    const s = session(state);
    expect(s.items.map((i) => i.id)).toEqual(['user-1', 'a1']);
    expect(s.items[0]).toMatchObject({ text: 'hi', context });
    expect(s.items[0]).not.toHaveProperty('delivery');
    expect(s.index).toEqual({ 'm:user-1': 0, 'm:a1': 1 });
  });

  it('matches echoes by text, so prompts from another device do not consume ours', () => {
    const state = run([event(started), pending('l1', 'mine'), echo(2, 'user-1', 'theirs')]);
    expect(session(state).items.map((i) => i.id)).toEqual(['l1', 'user-1']);
    expect(session(state).index).toEqual({ 'q:l1': 0, 'm:user-1': 1 });
  });

  it('marks a rejected prompt failed, retries and discards it', () => {
    let state = run([event(started), pending('l1', 'a'), pending('l2', 'b')]);
    state = reducer(state, { type: 'prompt.failed', sessionId: 's1', localId: 'l1' });
    expect(session(state).items[0]).toMatchObject({ delivery: 'failed' });
    expect(reducer(state, { type: 'prompt.failed', sessionId: 's1', localId: 'l1' })).toBe(state);
    state = reducer(state, { type: 'prompt.retry', sessionId: 's1', localId: 'l1' });
    expect(session(state).items[0]).toMatchObject({ delivery: 'sending' });
    state = reducer(state, { type: 'prompt.discard', sessionId: 's1', localId: 'l1' });
    expect(session(state).items.map((i) => i.id)).toEqual(['l2']);
    expect(session(state).index).toEqual({ 'q:l2': 0 });
    // Unknown ids and sessions change nothing.
    expect(reducer(state, { type: 'prompt.discard', sessionId: 's1', localId: 'zz' })).toBe(state);
    expect(reducer(state, { type: 'prompt.retry', sessionId: 's1', localId: 'zz' })).toBe(state);
    expect(reducer(state, pending('x', 'y'))).not.toBe(state);
    expect(reducer(state, { ...pending('x', 'y'), sessionId: 'nope' })).toBe(state);
  });

  it('a failed prompt that did reach the host is replaced by its echo', () => {
    const state = run([
      event(started),
      pending('l1', 'hi'),
      { type: 'prompt.failed', sessionId: 's1', localId: 'l1' },
      echo(2, 'user-1', 'hi'),
    ]);
    expect(session(state).items.map((i) => i.id)).toEqual(['user-1']);
  });

  it('records when a session last changed and how long a tool took', () => {
    const at = (seq: number, ts: number, e: ProtocolEvent) => event({ ...e, seq, ts });
    const state = run([
      at(1, 1000, started),
      at(2, 2000, ev(2, 'tool.call', { callId: 'c', name: 'bash', summary: 'ls' })),
      at(3, 3500, ev(3, 'tool.result', { callId: 'c', status: 'ok' })),
    ]);
    expect(session(state).updatedAt).toBe(3500);
    expect(session(state).items[0]).toMatchObject({ ts: 2000, endTs: 3500 });
  });
});

describe('reducer: app state', () => {
  it('tracks connection, agents and notices', () => {
    let state = run([
      { type: 'connection', state: { phase: 'open' } },
      { type: 'agents', agents: [{ id: 'mock', displayName: 'Mock', capabilities: caps }] },
      { type: 'notice', text: 'oops' },
    ]);
    expect(state).toMatchObject({
      connection: { phase: 'open' },
      notice: { id: 1, text: 'oops', level: 'error' },
    });
    // Every notice gets a new id (so a repeated message re-arms auto-dismiss); level is kept.
    state = reducer(state, { type: 'notice', text: 'oops', level: 'warn' });
    expect(state.notice).toEqual({ id: 2, text: 'oops', level: 'warn' });
    state = reducer(state, { type: 'notice', text: undefined });
    expect(state).not.toHaveProperty('notice');
  });

  it('adds, selects and deselects sessions', () => {
    let state = run([
      { type: 'session.add', sessionId: 'a', agentId: 'mock' },
      { type: 'session.add', sessionId: 'b', agentId: 'mock', select: true },
    ]);
    expect(state.order).toEqual(['b', 'a']);
    expect(activeSession(state)?.id).toBe('b');
    expect(reducer(state, { type: 'session.add', sessionId: 'a', agentId: 'mock' })).toBe(state);
    state = reducer(state, { type: 'session.add', sessionId: 'a', agentId: 'mock', select: true });
    expect(state.order).toEqual(['b', 'a']);
    expect(state.activeSessionId).toBe('a');
    expect(reducer(state, { type: 'session.select', sessionId: 'nope' })).toBe(state);
    state = reducer(state, { type: 'session.select', sessionId: undefined });
    expect(activeSession(state)).toBeUndefined();
    expect(reducer(state, { type: 'session.lost', sessionId: 'nope', message: '' })).toBe(state);
    expect(reducer(state, { type: 'sync.started', sessionId: 'nope' })).toBe(state);
  });

  it('derives busy state and capabilities', () => {
    let state = run([
      { type: 'agents', agents: [{ id: 'mock', displayName: 'Mock', capabilities: caps }] },
      { type: 'session.add', sessionId: 's1', agentId: 'mock' },
    ]);
    expect(capabilitiesOf(state, session(state))).toEqual(caps);
    expect(isBusy(session(state))).toBe(false);
    const own = { ...caps, interrupt: false };
    state = run(
      [
        event(
          ev(1, 'session.started', { ...(started.data as object), capabilities: own } as never),
        ),
        event(ev(2, 'status', { state: 'thinking' })),
      ],
      state,
    );
    expect(capabilitiesOf(state, session(state))).toEqual(own);
    expect(isBusy(session(state))).toBe(true);
    expect(capabilitiesOf(initialState, { ...session(state), info: undefined } as never)).toBe(
      undefined,
    );
  });
});

describe('reducer: titles', () => {
  const started = ev(1, 'session.started', {
    agent: { id: 'mock', displayName: 'Mock' },
    capabilities: caps,
    workspace: { name: 'demo' },
    model: 'fast',
  });
  const s1 = (state: AppState) => state.sessions.s1 as SessionView;

  it('derives a title from the first prompt, else agent · workspace, else the agent id', () => {
    expect(sessionTitle(s1(run([{ type: 'session.add', sessionId: 's1', agentId: 'm' }])))).toBe(
      'm',
    );
    const base = run([event(started)]);
    expect(sessionTitle(s1(base))).toBe('Mock · demo');
    expect(sessionSubtitle(s1(base))).toBe('Mock · demo · fast');
    const long = `  first\n  prompt ${'x'.repeat(80)}`;
    const chat = run(
      [
        event(ev(2, 'message.delta', { messageId: 'a', role: 'assistant', text: 'hi' })),
        event(ev(3, 'message.delta', { messageId: 'u', role: 'user', text: long })),
      ],
      base,
    );
    expect(sessionTitle(s1(chat))).toBe(`first prompt ${'x'.repeat(47)}…`);
    expect(sessionSubtitle(emptySessionLike())).toBe('agent');
  });

  it('renames (trimmed), clears with an empty title, and ignores unknown sessions', () => {
    const base = run([event(started)]);
    const renamed = reducer(base, { type: 'session.rename', sessionId: 's1', title: '  Fix  ' });
    expect(s1(renamed).title).toBe('Fix');
    expect(sessionTitle(s1(renamed))).toBe('Fix');
    expect(reducer(renamed, { type: 'session.rename', sessionId: 's1', title: 'Fix' })).toBe(
      renamed,
    );
    const cleared = reducer(renamed, { type: 'session.rename', sessionId: 's1', title: ' ' });
    expect(s1(cleared).title).toBeUndefined();
    expect(reducer(base, { type: 'session.rename', sessionId: 'nope', title: 'x' })).toBe(base);
  });

  it('restores a saved title on add', () => {
    const state = reducer(initialState, {
      type: 'session.add',
      sessionId: 's1',
      agentId: 'mock',
      title: 'Saved',
    });
    expect(s1(state).title).toBe('Saved');
  });

  it('removes a session (and the selection if it was active)', () => {
    const state = run([
      { type: 'session.add', sessionId: 's1', agentId: 'mock' },
      { type: 'session.add', sessionId: 's2', agentId: 'mock', select: true },
    ]);
    const gone = reducer(state, { type: 'session.remove', sessionId: 's2' });
    expect(gone.order).toEqual(['s1']);
    expect(gone.activeSessionId).toBeUndefined();
    const other = reducer(state, { type: 'session.remove', sessionId: 's1' });
    expect(other.activeSessionId).toBe('s2');
    expect(reducer(state, { type: 'session.remove', sessionId: 'nope' })).toBe(state);
  });
});

function emptySessionLike(): SessionView {
  return run([{ type: 'session.add', sessionId: 's1', agentId: 'agent' }]).sessions
    .s1 as SessionView;
}

describe('createStore', () => {
  it('notifies subscribers only on change and supports unsubscribe', () => {
    const store = createStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.dispatch({ type: 'session.select', sessionId: 'missing' });
    expect(calls).toBe(0);
    store.dispatch({ type: 'notice', text: 'x' });
    expect(calls).toBe(1);
    expect(store.getState().notice?.text).toBe('x');
    off();
    store.dispatch({ type: 'notice', text: 'y' });
    expect(calls).toBe(1);
  });
});
