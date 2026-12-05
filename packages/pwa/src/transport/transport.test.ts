import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHost } from '../testing/fake-host.js';
import { backoffDelay } from './backoff.js';
import { type ConnectionState, type Inbound, RequestError, Transport } from './transport.js';

const tick = () => vi.advanceTimersByTimeAsync(0);

function setup(overrides: Partial<ConstructorParameters<typeof Transport>[0]> = {}) {
  const host = new FakeHost();
  const states: ConnectionState[] = [];
  const inbound: Inbound[] = [];
  let opened = 0;
  const t = new Transport({
    url: 'ws://h/ws',
    token: 'tok',
    connect: host.connect,
    onState: (s) => states.push(s),
    onInbound: (m) => inbound.push(m),
    onOpen: () => opened++,
    random: () => 0.5,
    ...overrides,
  });
  return { host, t, states, inbound, opened: () => opened };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('backoffDelay', () => {
  const opts = { baseMs: 100, maxMs: 1000 };
  it('grows exponentially with equal jitter and caps', () => {
    expect(backoffDelay(0, opts, () => 0)).toBe(50);
    expect(backoffDelay(0, opts, () => 0.999)).toBe(100);
    expect(backoffDelay(3, opts, () => 0)).toBe(400);
    expect(backoffDelay(50, opts, () => 0)).toBe(500);
    expect(backoffDelay(-1, opts, () => 0)).toBe(50);
  });
});

describe('Transport', () => {
  it('sends hello with token and version, then opens', async () => {
    const { host, t, states, opened } = setup();
    t.start();
    t.start(); // idempotent while connecting
    await tick();
    expect(host.sockets).toHaveLength(1);
    expect(host.last.sent[0]).toMatchObject({
      type: 'hello',
      data: { token: 'tok', protocolVersion: expect.any(String) },
    });
    expect(states.map((s) => s.phase)).toEqual(['connecting', 'open']);
    expect(t.state.phase).toBe('open');
    expect(opened()).toBe(1);
  });

  it('correlates requests and validates results', async () => {
    const { host, t } = setup();
    t.start();
    await tick();
    await expect(t.request('agents.list', {})).resolves.toMatchObject({
      agents: [{ id: 'mock' }],
    });
    host.override('agents.list', (s, cmd) =>
      s.push({ type: 'response', id: cmd.id, ok: true, result: { agents: 'nope' } }),
    );
    await expect(t.request('agents.list', {})).rejects.toMatchObject({ code: 'bad_response' });
    host.override('interrupt', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'unsupported', message: 'no' },
      }),
    );
    const err = await t.request('interrupt', { sessionId: 's' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RequestError);
    expect(err).toMatchObject({ code: 'unsupported', message: 'no' });
  });

  it('rejects requests while not open and on timeout', async () => {
    const { host, t } = setup({ requestTimeoutMs: 1000 });
    await expect(t.request('ping', {})).rejects.toMatchObject({ code: 'disconnected' });
    t.start();
    await tick();
    host.override('interrupt', () => {});
    const p = t.request('interrupt', { sessionId: 's' });
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('routes events, unknown envelopes and invalid payloads; drops junk', async () => {
    const { host, t, inbound } = setup();
    t.start();
    await tick();
    const base = { v: '0.2.0', sessionId: 's1', agentId: 'mock', ts: 0 };
    host.last.push({ ...base, seq: 1, type: 'status', data: { state: 'thinking' } });
    host.last.push({ ...base, seq: 2, type: 'future.thing', data: { x: 1 } });
    host.last.push({ ...base, seq: 3, type: 'status', data: { state: 'sleeping' } });
    host.last.push('not json');
    host.last.push({ hello: 'world' });
    host.last.push({ type: 'response', id: 'unknown-id', ok: true, result: {} });
    await tick();
    expect(inbound.map((m) => (m.kind === 'event' ? m.event.type : m.reason))).toEqual([
      'status',
      'unknown',
      'invalid',
    ]);
  });

  it('reconnects with backoff after a drop and re-runs onOpen', async () => {
    const { host, t, states, opened } = setup({ backoff: { baseMs: 100, maxMs: 1000 } });
    t.start();
    await tick();
    const pending = t.request('ping', {});
    host.last.serverClose(1006); // before the queued reply is delivered
    await expect(pending).rejects.toMatchObject({ code: 'disconnected' });
    expect(t.state).toEqual({ phase: 'waiting', attempt: 0, retryInMs: 75 });
    await vi.advanceTimersByTimeAsync(75);
    expect(host.sockets).toHaveLength(2);
    expect(t.state.phase).toBe('open');
    expect(opened()).toBe(2);
    expect(states.map((s) => s.phase)).toEqual([
      'connecting',
      'open',
      'waiting',
      'connecting',
      'open',
    ]);
  });

  it('fails pending requests when the socket closes', async () => {
    const { host, t } = setup();
    t.start();
    await tick();
    host.override('interrupt', () => {});
    const p = t.request('interrupt', { sessionId: 's' });
    host.last.serverClose(1001);
    await expect(p).rejects.toMatchObject({ code: 'disconnected' });
  });

  it('backs off further when connecting keeps failing', async () => {
    const { host, t } = setup({ backoff: { baseMs: 100, maxMs: 1000 } });
    host.autoOpen = false;
    t.start();
    host.last.serverClose(1006);
    expect(t.state).toMatchObject({ phase: 'waiting', attempt: 1, retryInMs: 150 });
    await vi.advanceTimersByTimeAsync(150);
    host.last.serverClose(1006);
    expect(t.state).toMatchObject({ phase: 'waiting', attempt: 2, retryInMs: 300 });
  });

  it('waits the maximum when rate limited', async () => {
    const { host, t } = setup({ backoff: { baseMs: 100, maxMs: 1000 } });
    t.start();
    await tick();
    host.last.serverClose(4429, 'rate limited');
    expect(t.state).toMatchObject({ phase: 'waiting', retryInMs: 750 });
  });

  it('stops for good on a bad token (hello error or 4401)', async () => {
    const { host, t } = setup({ token: 'wrong' });
    t.start();
    await tick();
    await tick();
    expect(t.state).toEqual({ phase: 'failed', reason: 'unauthorized', message: 'bad token' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.sockets).toHaveLength(1);

    const b = setup();
    b.t.start();
    await tick();
    b.host.last.serverClose(4401, 'device revoked');
    expect(b.t.state).toEqual({
      phase: 'failed',
      reason: 'unauthorized',
      message: 'device revoked',
    });
    b.t.start(); // explicit restart is allowed (e.g. after re-pairing)
    expect(b.host.sockets).toHaveLength(2);
  });

  it('reports an incompatible protocol', async () => {
    const { host, t } = setup();
    host.override('hello', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'incompatible_version', message: 'major 1 vs 0' },
      }),
    );
    t.start();
    await tick();
    expect(t.state).toEqual({ phase: 'failed', reason: 'incompatible', message: 'major 1 vs 0' });
    const b = setup();
    b.t.start();
    await tick();
    b.host.last.serverClose(4400);
    expect(b.t.state).toMatchObject({ phase: 'failed', reason: 'incompatible' });
  });

  it('retries when hello fails for another reason or times out', async () => {
    const { host, t } = setup({ requestTimeoutMs: 500 });
    host.override('hello', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'internal', message: 'boom' },
      }),
    );
    t.start();
    await tick();
    expect(t.state.phase).toBe('waiting');
    host.override('hello', () => {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.state.phase).toBe('connecting');
    await vi.advanceTimersByTimeAsync(500);
    expect(t.state.phase).toBe('waiting');
  });

  it('probes an idle socket and drops it when the probe goes unanswered', async () => {
    const { host, t } = setup({ heartbeatMs: 1000, pingTimeoutMs: 300 });
    t.start();
    await tick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.last.commands('ping')).toHaveLength(1);
    expect(t.state.phase).toBe('open');
    host.last.alive = false; // the network silently died
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.state.phase).toBe('open');
    await vi.advanceTimersByTimeAsync(300);
    expect(t.state.phase).toBe('waiting');
    expect(host.sockets[0]?.closedWith).toBeDefined();
  });

  it('skips the probe while traffic is flowing; any reply counts as alive', async () => {
    const { host, t } = setup({ heartbeatMs: 1000, pingTimeoutMs: 300 });
    t.start();
    await tick();
    await vi.advanceTimersByTimeAsync(900);
    host.last.push({ type: 'response', id: 'x', ok: true, result: {} });
    await vi.advanceTimersByTimeAsync(100);
    expect(host.last.commands('ping')).toHaveLength(0);
    host.override('ping', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'unsupported', message: 'older server' },
      }),
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.state.phase).toBe('open');
  });

  it('wake() retries immediately while waiting and probes while open', async () => {
    const { host, t } = setup({ backoff: { baseMs: 10_000, maxMs: 10_000 } });
    t.start();
    await tick();
    t.wake();
    t.wake(); // one probe at a time
    expect(host.last.commands('ping')).toHaveLength(1);
    await tick();
    host.last.serverClose(1006);
    expect(t.state.phase).toBe('waiting');
    t.wake();
    await tick();
    expect(host.sockets).toHaveLength(2);
    expect(t.state.phase).toBe('open');
  });

  it('abandons an attempt that never opens and retries with backoff', async () => {
    const { host, t, states } = setup({
      connectTimeoutMs: 5000,
      backoff: { baseMs: 100, maxMs: 100 },
    });
    host.autoOpen = false;
    t.start();
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.state.phase).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1);
    expect(t.state).toMatchObject({ phase: 'waiting', attempt: 1 });
    expect(host.sockets[0]?.closedWith).toEqual({ code: 1000, reason: 'disconnected' });
    host.autoOpen = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(host.sockets).toHaveLength(2);
    expect(t.state.phase).toBe('open');
    // The timer is cleared once open: nothing drops a healthy connection later.
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.state.phase).toBe('open');
    expect(states.filter((s) => s.phase === 'open')).toHaveLength(1);
  });

  it('times out a socket that opens but never answers hello', async () => {
    const { host, t } = setup({ connectTimeoutMs: 3000 });
    host.override('hello', () => {});
    t.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.state.phase).toBe('waiting');
  });

  it('wake() replaces a stalled attempt but leaves a fresh one alone', async () => {
    const { host, t } = setup({ connectTimeoutMs: 60_000 });
    host.autoOpen = false;
    t.start();
    await vi.advanceTimersByTimeAsync(500);
    t.wake();
    expect(host.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    host.autoOpen = true;
    t.wake();
    expect(host.sockets).toHaveLength(2);
    expect(host.sockets[0]?.closedWith).toBeDefined();
    await tick();
    expect(t.state.phase).toBe('open');
  });

  it('stop() closes the socket, rejects pending and stays stopped', async () => {
    const { host, t } = setup();
    t.start();
    await tick();
    host.override('interrupt', () => {});
    const p = t.request('interrupt', { sessionId: 's' });
    t.stop();
    await expect(p).rejects.toMatchObject({ code: 'disconnected' });
    expect(host.last.closedWith).toEqual({ code: 1000, reason: 'stopped' });
    expect(t.state.phase).toBe('stopped');
    host.last.serverClose(1006); // late close from the abandoned socket is ignored
    t.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.sockets).toHaveLength(1);
  });
});
