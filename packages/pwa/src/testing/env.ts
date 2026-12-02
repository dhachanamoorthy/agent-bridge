import { act } from 'preact/test-utils';
import { vi } from 'vitest';
import type { Environment } from '../ui/root.js';
import type { FakeHost } from './fake-host.js';

/** Several act() rounds: effects queued in one round (e.g. client.start) run at its end. */
export const settle = async () => {
  for (let round = 0; round < 3; round++) {
    await act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    });
  }
};

export function environment(host: FakeHost, over: Partial<Environment> = {}) {
  const data = new Map<string, string>();
  const wake: (() => void)[] = [];
  const env: Environment = {
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    },
    connect: host.connect,
    fetch: vi.fn(
      async () => new Response(JSON.stringify({ deviceId: 'd1', token: 'tok' }), { status: 200 }),
    ),
    wsUrl: 'ws://h/ws',
    hash: '',
    userAgent: 'iPhone',
    clearHash: vi.fn(),
    copy: vi.fn(async () => {}),
    applyTheme: vi.fn(),
    onWake(listener) {
      wake.push(listener);
      return () => wake.splice(wake.indexOf(listener), 1);
    },
    ...over,
  };
  return { env, wake };
}
