import { describe, expect, it } from 'vitest';
import {
  type KeyValueStore,
  loadCredentials,
  loadDraft,
  loadRecentFiles,
  loadSessions,
  loadTheme,
  rememberFiles,
  saveCredentials,
  saveDraft,
  saveSessions,
  saveTheme,
} from './persist.js';
import { emptySession, initialState } from './reducer.js';

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const broken: KeyValueStore = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('quota');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

describe('credentials', () => {
  it('round-trips and clears', () => {
    const s = memory();
    expect(loadCredentials(s)).toBeUndefined();
    saveCredentials(s, { deviceId: 'd', token: 't' });
    expect(loadCredentials(s)).toEqual({ deviceId: 'd', token: 't' });
    saveCredentials(s, undefined);
    expect(s.data.size).toBe(0);
  });

  it('rejects malformed values and survives broken storage', () => {
    const s = memory();
    s.data.set('agent-bridge.device', '{"deviceId":"d"}');
    expect(loadCredentials(s)).toBeUndefined();
    s.data.set('agent-bridge.device', '{nope');
    expect(loadCredentials(s)).toBeUndefined();
    expect(loadCredentials(broken)).toBeUndefined();
    expect(() => saveCredentials(broken, { deviceId: 'd', token: 't' })).not.toThrow();
  });
});

describe('sessions', () => {
  it('saves ids (not history), skips lost sessions, and keeps the active one', () => {
    const s = memory();
    const state = {
      ...initialState,
      sessions: {
        a: emptySession('a', 'mock'),
        b: { ...emptySession('b', 'mock'), lost: 'gone' },
      },
      order: ['b', 'a', 'ghost'],
      activeSessionId: 'a',
    };
    saveSessions(s, state);
    expect(JSON.parse(s.data.get('agent-bridge.sessions') ?? '')).toEqual({
      sessions: [{ id: 'a', agentId: 'mock' }],
      active: 'a',
    });
    expect(loadSessions(s)).toEqual({ sessions: [{ id: 'a', agentId: 'mock' }], active: 'a' });
  });

  it('filters malformed entries and a dangling active id', () => {
    const s = memory();
    expect(loadSessions(s)).toEqual({ sessions: [] });
    s.data.set(
      'agent-bridge.sessions',
      JSON.stringify({ sessions: [{ id: 'a', agentId: 'm' }, { id: 3 }, null], active: 'zzz' }),
    );
    expect(loadSessions(s)).toEqual({ sessions: [{ id: 'a', agentId: 'm' }] });
    s.data.set('agent-bridge.sessions', '"string"');
    expect(loadSessions(s)).toEqual({ sessions: [] });
  });
});

describe('session titles', () => {
  it('saves and restores user titles, dropping invalid ones', () => {
    const store = memory();
    const s1 = { ...emptySession('s1', 'mock'), title: 'Refactor' };
    saveSessions(store, { ...initialState, sessions: { s1 }, order: ['s1'] });
    expect(loadSessions(store).sessions).toEqual([
      { id: 's1', agentId: 'mock', title: 'Refactor' },
    ]);
    store.setItem(
      'agent-bridge.sessions',
      JSON.stringify({
        sessions: [
          { id: 'a', agentId: 'm', title: 7 },
          { id: 'b', agentId: 'm', title: 'x'.repeat(500) },
        ],
      }),
    );
    const [a, b] = loadSessions(store).sessions;
    expect(a).toEqual({ id: 'a', agentId: 'm' });
    expect(b?.title).toHaveLength(120);
  });
});

describe('theme', () => {
  it('defaults to system, round-trips, and clears on system', () => {
    const store = memory();
    expect(loadTheme(store)).toBe('system');
    saveTheme(store, 'dark');
    expect(loadTheme(store)).toBe('dark');
    saveTheme(store, 'system');
    expect(store.data.size).toBe(0);
    store.setItem('agent-bridge.theme', '"neon"');
    expect(loadTheme(store)).toBe('system');
    expect(loadTheme(broken)).toBe('system');
  });
});

describe('recent files', () => {
  it('keeps unique paths newest first, capped', () => {
    const store = memory();
    expect(loadRecentFiles(store)).toEqual([]);
    rememberFiles(store, ['a.ts', 'b.ts']);
    expect(rememberFiles(store, ['b.ts', 'c.ts'])).toEqual(['b.ts', 'c.ts', 'a.ts']);
    rememberFiles(
      store,
      Array.from({ length: 30 }, (_, i) => `f${i}.ts`),
    );
    expect(loadRecentFiles(store)).toHaveLength(20);
    store.setItem('agent-bridge.recent-files', JSON.stringify(['ok', 3, '']));
    expect(loadRecentFiles(store)).toEqual(['ok']);
  });
});

describe('drafts', () => {
  it('round-trips text and valid references, and removes empty drafts', () => {
    const store = memory();
    expect(loadDraft(store, 's1')).toEqual({ text: '', context: [] });
    saveDraft(store, 's1', { text: 'hi', context: [{ kind: 'file', path: 'a.ts' }] });
    expect(loadDraft(store, 's1')).toEqual({
      text: 'hi',
      context: [{ kind: 'file', path: 'a.ts' }],
    });
    saveDraft(store, 's1', { text: '', context: [] });
    expect(store.data.size).toBe(0);
  });

  it('drops malformed parts (e.g. unsafe paths)', () => {
    const store = memory();
    store.setItem(
      'agent-bridge.draft.s1',
      JSON.stringify({
        text: 5,
        context: [
          { kind: 'file', path: '../etc/passwd' },
          { kind: 'file', path: 'ok.ts' },
        ],
      }),
    );
    expect(loadDraft(store, 's1')).toEqual({
      text: '',
      context: [{ kind: 'file', path: 'ok.ts' }],
    });
    store.setItem('agent-bridge.draft.s1', JSON.stringify({ text: 'x', context: 'nope' }));
    expect(loadDraft(store, 's1')).toEqual({ text: 'x', context: [] });
    store.setItem('agent-bridge.draft.s1', '7');
    expect(loadDraft(store, 's1')).toEqual({ text: '', context: [] });
  });
});
