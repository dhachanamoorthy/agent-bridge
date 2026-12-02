import { describe, expect, it } from 'vitest';
import {
  type KeyValueStore,
  loadCredentials,
  loadSessions,
  saveCredentials,
  saveSessions,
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
