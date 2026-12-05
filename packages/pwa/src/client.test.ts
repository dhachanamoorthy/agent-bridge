import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from './client.js';
import { type KeyValueStore, loadSessions } from './state/persist.js';
import type { SessionView } from './state/reducer.js';
import { createStore } from './state/store.js';
import { FakeHost } from './testing/fake-host.js';

const tick = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

function memoryStorage(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

function setup(storage?: KeyValueStore) {
  const host = new FakeHost();
  const store = createStore();
  const client = new Client({
    store,
    url: 'ws://h/ws',
    token: 'tok',
    connect: host.connect,
    random: () => 0,
    backoff: { baseMs: 100, maxMs: 100 },
    ...(storage ? { storage } : {}),
  });
  const session = (id: string): SessionView => {
    const s = store.getState().sessions[id];
    if (!s) throw new Error(`no session ${id}`);
    return s;
  };
  return { host, store, client, session };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Client', () => {
  it('loads agents on open and creates a session that streams', async () => {
    const { host, store, client, session } = setup();
    client.start();
    await tick();
    expect(store.getState().agents?.map((a) => a.id)).toEqual(['mock']);
    const id = await client.createSession('mock');
    await tick();
    expect(id).toBe('s1');
    expect(store.getState().activeSessionId).toBe('s1');
    expect(session('s1').info?.agent.displayName).toBe('Mock');

    expect(await client.sendPrompt('s1', 'hi', [{ kind: 'file', path: 'a.ts' }])).toBe(true);
    expect(host.last.commands('prompt.send').at(-1)?.data).toEqual({
      sessionId: 's1',
      text: 'hi',
      context: [{ kind: 'file', path: 'a.ts' }],
    });
    await client.sendPrompt('s1', 'no context', []);
    expect(host.last.commands('prompt.send').at(-1)?.data).toEqual({
      sessionId: 's1',
      text: 'no context',
    });
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a', role: 'assistant', text: 'yo' },
    });
    await tick();
    // Each prompt was shown at once, then replaced by the host's echo.
    expect(session('s1').items).toEqual([
      expect.objectContaining({ kind: 'message', id: 'user-1', role: 'user', text: 'hi' }),
      expect.objectContaining({ kind: 'message', id: 'user-2', text: 'no context' }),
      expect.objectContaining({ kind: 'message', text: 'yo' }),
    ]);
    expect(session('s1').items[0]).toMatchObject({ context: [{ kind: 'file', path: 'a.ts' }] });
    expect(session('s1').items.some((i) => i.kind === 'message' && i.delivery)).toBe(false);
    await client.createSession('mock', 'big');
    expect(host.last.commands('session.create').at(-1)?.data).toEqual({
      agentId: 'mock',
      model: 'big',
    });
  });

  it('a removed session stays removed when its events keep arriving', async () => {
    const storage = memoryStorage();
    const { host, store, client } = setup(storage);
    client.start();
    await tick();
    await client.createSession('mock');
    await tick();
    client.forget('s1');
    // Still subscribed on the server: a live event and an unknown one arrive after the removal.
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a', role: 'assistant', text: 'x' },
    });
    host.last.push({
      v: 1,
      seq: 99,
      sessionId: 's1',
      agentId: 'mock',
      ts: 1,
      type: 'future.thing',
      data: {},
    });
    await tick();
    expect(store.getState().sessions.s1).toBeUndefined();
    expect(store.getState().order).toEqual([]);
    expect(loadSessions(storage).sessions).toEqual([]);
    expect(host.last.commands('sync')).toHaveLength(0);
  });

  it('reconnects and syncs with zero lost or duplicated events', async () => {
    const { host, client, session } = setup();
    client.start();
    await tick();
    await client.createSession('mock');
    await tick();
    for (let i = 0; i < 3; i++) {
      host.emit('s1', {
        type: 'message.delta',
        data: { messageId: 'a', role: 'assistant', text: `${i}` },
      });
    }
    await tick();
    host.last.serverClose(1006);
    // Events produced while the phone is offline.
    for (let i = 3; i < 6; i++) {
      host.emit('s1', {
        type: 'message.delta',
        data: { messageId: 'a', role: 'assistant', text: `${i}` },
      });
    }
    await vi.advanceTimersByTimeAsync(100);
    await tick();
    expect(host.sockets).toHaveLength(2);
    expect(host.last.commands('sync')[0]?.data).toEqual({ sessionId: 's1', afterSeq: 4 });
    host.emit('s1', { type: 'message.done', data: { messageId: 'a' } });
    await tick();
    const s = session('s1');
    expect(s.lastSeq).toBe(8);
    expect(s.items).toEqual([
      expect.objectContaining({ kind: 'message', text: '012345', done: true }),
    ]);
    expect(s.syncing).toBe(false);
  });

  it('re-syncs on a live gap', async () => {
    const { host, client, session } = setup();
    client.start();
    await tick();
    await client.createSession('mock');
    await tick();
    // Simulate a dropped frame: append to the log without pushing, then push the next one.
    host.logs.get('s1')?.push({
      v: '0.2.0',
      seq: 2,
      sessionId: 's1',
      agentId: 'mock',
      ts: 0,
      type: 'status',
      data: { state: 'thinking' },
    });
    host.emit('s1', { type: 'status', data: { state: 'running' } });
    await tick();
    expect(host.last.commands('sync')).toHaveLength(1);
    expect(session('s1')).toMatchObject({
      lastSeq: 3,
      needsSync: false,
      status: { state: 'running' },
    });
  });

  it('renders unknown events, drops invalid ones, and re-syncs gaps after them', async () => {
    const { host, client, session } = setup();
    client.start();
    await tick();
    await client.createSession('mock');
    await tick();
    const env = { v: '0.3.0', sessionId: 's1', agentId: 'mock', ts: 0 };
    host.last.push({ ...env, seq: 2, type: 'agent.mood', data: {} });
    host.last.push({ ...env, seq: 3, type: 'status', data: { state: 'bogus' } });
    host.last.push({ ...env, seq: 9, type: 'agent.mood', data: {} });
    await tick();
    expect(session('s1').items).toEqual([
      expect.objectContaining({ kind: 'event', type: 'agent.mood' }),
    ]);
    expect(host.last.commands('sync')).toHaveLength(1);
  });

  it('marks sessions the server no longer knows as lost', async () => {
    const storage = memoryStorage();
    storage.setItem(
      'agent-bridge.sessions',
      JSON.stringify({ sessions: [{ id: 'old', agentId: 'mock' }], active: 'old' }),
    );
    const { store, client, session } = setup(storage);
    expect(store.getState().activeSessionId).toBe('old');
    client.start();
    await tick();
    expect(session('old').lost).toBe('unknown session');
    expect(loadSessions(storage).sessions).toEqual([]);
  });

  it('restores saved sessions and replays them from the start', async () => {
    const storage = memoryStorage();
    const first = setup(storage);
    first.client.start();
    await tick();
    await first.client.createSession('mock');
    await tick();
    first.host.emit('s1', { type: 'status', data: { state: 'idle' } });
    first.client.stop();
    expect(loadSessions(storage)).toEqual({
      sessions: [{ id: 's1', agentId: 'mock' }],
      active: 's1',
    });

    const second = setup(storage);
    second.host.logs.set('s1', first.host.logs.get('s1') ?? []);
    second.client.start();
    await tick();
    expect(second.host.last.commands('sync')[0]?.data).toEqual({ sessionId: 's1', afterSeq: 0 });
    expect(second.session('s1').lastSeq).toBe(2);
    second.client.select(undefined);
    expect(loadSessions(storage).active).toBeUndefined();
  });

  it('answers permissions and closes cards that can no longer be answered', async () => {
    const { host, store, client, session } = setup();
    client.start();
    await tick();
    await client.createSession('mock');
    const request = (requestId: string) =>
      host.emit('s1', {
        type: 'permission.request',
        data: {
          requestId,
          action: 'Run',
          detail: 'ls',
          options: [{ id: 'yes', label: 'Yes', decision: 'allow' }],
        },
      });
    request('r1');
    request('r2');
    await tick();
    await client.respond('s1', 'r1', 'yes');
    expect(host.last.commands('permission.respond')[0]?.data).toEqual({
      sessionId: 's1',
      requestId: 'r1',
      optionId: 'yes',
    });
    host.override('permission.respond', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'not_found', message: 'no such request' },
      }),
    );
    await client.respond('s1', 'r2', 'yes');
    expect(session('s1').items.map((i) => (i.kind === 'permission' ? i.state : ''))).toEqual([
      'answered',
      'closed',
    ]);
    expect(store.getState().notice).toMatchObject({ text: 'no such request', level: 'error' });
    client.dismissNotice();
    expect(store.getState().notice).toBeUndefined();
  });

  it('turns failures into notices instead of throwing', async () => {
    const { host, store, client } = setup();
    expect(await client.sendPrompt('s1', 'offline')).toBe(false);
    expect(store.getState().notice).toMatchObject({ text: /Not connected/, level: 'warn' });
    client.start();
    await tick();
    host.override('interrupt', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'unsupported', message: 'cannot interrupt' },
      }),
    );
    await client.interrupt('s1');
    expect(store.getState().notice?.text).toBe('cannot interrupt');
    expect(await client.createSession('nope')).toBe('s1'); // fake host accepts any agent
    host.override('agents.list', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'internal', message: 'agents broke' },
      }),
    );
    host.last.serverClose(1006);
    await vi.advanceTimersByTimeAsync(100);
    await tick();
    expect(store.getState().notice?.text).toBe('agents broke');
    host.override('permission.respond', () => {
      throw 'not an error';
    });
    const err = await client.respond('s1', 'r', 'o').catch((e: unknown) => e);
    expect(err).toBeUndefined();
    expect(store.getState().notice?.text).toBe('Something went wrong');
  });

  it('marks a rejected prompt failed, then retries or discards it', async () => {
    const { host, client, session } = setup();
    client.start();
    await tick();
    await client.createSession('mock');
    await tick();
    host.override('prompt.send', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'bad_request', message: 'a turn is already running' },
      }),
    );
    const context = [{ kind: 'file' as const, path: 'a.ts' }];
    expect(await client.sendPrompt('s1', 'again', context)).toBe(false);
    const failed = session('s1').items.at(-1);
    expect(failed).toMatchObject({ text: 'again', delivery: 'failed' });
    const localId = failed?.id ?? '';

    // Retry with the same text and context; the host now echoes and accepts it.
    host.override('prompt.send', undefined);
    expect(await client.retryPrompt('s1', localId)).toBe(true);
    await tick();
    expect(host.last.commands('prompt.send').at(-1)?.data).toEqual({
      sessionId: 's1',
      text: 'again',
      context,
    });
    expect(session('s1').items.at(-1)).toMatchObject({ id: 'user-1', text: 'again', context });
    expect(await client.retryPrompt('s1', localId)).toBe(false); // already delivered

    // Discard hands the text back (for editing) and removes the item.
    host.override('prompt.send', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'bad_request', message: 'no' },
      }),
    );
    await client.sendPrompt('s1', 'drop me');
    const id = session('s1').items.at(-1)?.id ?? '';
    expect(client.discardPrompt('s1', id)).toEqual({ text: 'drop me', context: [] });
    expect(session('s1').items.some((i) => i.id === id)).toBe(false);
    expect(client.discardPrompt('s1', id)).toBeUndefined();
  });

  it('searches files and wakes the transport', async () => {
    const { host, client } = setup();
    client.start();
    await tick();
    host.override('files.search', (s, cmd) =>
      s.push({ type: 'response', id: cmd.id, ok: true, result: { files: [{ path: 'src/a.ts' }] } }),
    );
    expect(await client.searchFiles('a')).toEqual(['src/a.ts']);
    expect(await client.searchFiles('a', 5)).toEqual(['src/a.ts']);
    expect(host.last.commands('files.search').map((c) => c.data)).toEqual([
      { query: 'a' },
      { query: 'a', limit: 5 },
    ]);
    client.wake();
    expect(host.last.commands('ping')).toHaveLength(1);
    client.stop();
    expect(await client.searchFiles('a')).toEqual([]);
  });
});
