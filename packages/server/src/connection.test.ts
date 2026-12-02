import { createMockAdapter } from '@agent-bridge/adapter-mock';
import type { ContextService } from '@agent-bridge/context';
import { PROTOCOL_VERSION, type ProtocolEvent, type Response } from '@agent-bridge/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceRegistry } from './auth.js';
import { CloseCode, Connection } from './connection.js';
import { silentLogger } from './logger.js';
import { FailureRateLimiter } from './rate-limit.js';
import { SessionManager } from './sessions.js';

const context: ContextService = {
  resolve: async (refs) => refs.map((ref) => ({ ref, content: '' })),
  search: async (q, limit) =>
    ['src/app.ts', 'src/apple.ts'].filter((p) => p.includes(q)).slice(0, limit),
};

type Out = Response | ProtocolEvent;
const managers: SessionManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.dispose()));
});

function setup(opts: { maxFailures?: number } = {}) {
  const devices = new DeviceRegistry();
  const paired = devices.pair(devices.createPairingCode().code, 'Phone');
  if (!paired) throw new Error('pairing failed');
  const limiter = new FailureRateLimiter({ maxFailures: opts.maxFailures ?? 5 });
  const sessions = new SessionManager({
    adapters: [createMockAdapter({ timeScale: 0 })],
    context,
    cwd: '/w',
  });
  managers.push(sessions);
  const make = () => {
    const out: Out[] = [];
    const closed: { code: number; reason: string }[] = [];
    const conn = new Connection({
      devices,
      limiter,
      sessions,
      context,
      log: silentLogger,
      remote: '10.0.0.2',
      send: (m) => out.push(m),
      close: (code, reason) => closed.push({ code, reason }),
    });
    let n = 0;
    const call = async (type: string, data: unknown = {}) => {
      const id = `c${++n}`;
      await conn.handle(JSON.stringify({ id, type, data }));
      return out.find((m): m is Response => m.type === 'response' && m.id === id);
    };
    const hello = (token = paired.token, protocolVersion = PROTOCOL_VERSION) =>
      call('hello', {
        protocolVersion,
        client: { name: 'test', version: '1' },
        ...(token ? { token } : {}),
      });
    const events = () => out.filter((m): m is ProtocolEvent => m.type !== 'response');
    return { conn, out, closed, call, hello, events };
  };
  return { devices, paired, make };
}

describe('Connection: authentication', () => {
  it('accepts a valid token', async () => {
    const { make, paired } = setup();
    const c = make();
    expect(await c.hello()).toEqual({
      type: 'response',
      id: 'c1',
      ok: true,
      result: { protocolVersion: PROTOCOL_VERSION },
    });
    expect(c.conn.device?.id).toBe(paired.device.id);
    expect(await c.hello()).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  });

  it('refuses commands before hello and closes', async () => {
    const c = setup().make();
    expect(await c.call('agents.list')).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(c.closed).toEqual([{ code: CloseCode.unauthorized, reason: 'unauthorized' }]);
    expect(await c.call('agents.list')).toBeUndefined(); // closed: ignored
  });

  it('refuses bad/missing tokens and incompatible versions', async () => {
    const s = setup();
    const a = s.make();
    expect(await a.hello('ab1_wrong')).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(a.closed[0]?.code).toBe(CloseCode.unauthorized);
    expect(await s.make().hello('')).toMatchObject({ error: { code: 'unauthorized' } });
    const v = s.make();
    expect(await v.hello(s.paired.token, '9.0.0')).toMatchObject({
      error: { code: 'incompatible_version' },
    });
    expect(v.closed[0]?.code).toBe(CloseCode.incompatible);
  });

  it('rate-limits repeated failures, even for a valid token afterwards', async () => {
    const s = setup({ maxFailures: 2 });
    await s.make().hello('ab1_bad');
    await s.make().hello('ab1_bad');
    const c = s.make();
    expect(await c.hello()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(c.closed[0]?.code).toBe(CloseCode.rateLimited);
  });
});

describe('Connection: commands', () => {
  async function authed() {
    const s = setup();
    const c = s.make();
    await c.hello();
    return { ...s, c };
  }

  it('ignores junk and answers malformed or unknown commands', async () => {
    const { c } = await authed();
    const before = c.out.length;
    await c.conn.handle('not json');
    await c.conn.handle(JSON.stringify({ type: 'agents.list' }));
    expect(c.out.length).toBe(before);
    expect(await c.call('prompt.send', { text: '' })).toMatchObject({
      error: { code: 'bad_request' },
    });
    expect(await c.call('teleport', {})).toMatchObject({
      error: { code: 'unsupported', message: 'unknown command: teleport' },
    });
  });

  it('answers ping', async () => {
    const { c } = await authed();
    expect(await c.call('ping', {})).toMatchObject({ ok: true, result: {} });
  });

  it('lists agents and searches files', async () => {
    const { c } = await authed();
    expect(await c.call('agents.list')).toMatchObject({
      ok: true,
      result: { agents: [{ id: 'mock' }] },
    });
    expect(await c.call('files.search', { query: 'app', limit: 1 })).toMatchObject({
      result: { files: [{ path: 'src/app.ts' }] },
    });
    expect(await c.call('files.search', { query: 'apple' })).toMatchObject({
      result: { files: [{ path: 'src/apple.ts' }] },
    });
  });

  it('creates a session, streams its events, interrupts, answers permissions', async () => {
    const { c } = await authed();
    const created = await c.call('session.create', { agentId: 'mock' });
    if (!created?.ok) throw new Error('create failed');
    const { sessionId } = created.result as { sessionId: string };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    await settle();
    expect(c.events()[0]).toMatchObject({ type: 'session.started', seq: 1, sessionId });

    expect(await c.call('prompt.send', { sessionId, text: 'permission-storm' })).toMatchObject({
      ok: true,
    });
    await settle();
    const req = c.events().find((e) => e.type === 'permission.request');
    if (req?.type !== 'permission.request') throw new Error('no permission request');
    expect(
      await c.call('permission.respond', {
        sessionId,
        requestId: req.data.requestId,
        optionId: req.data.options[0]?.id,
      }),
    ).toMatchObject({ ok: true });
    expect(await c.call('interrupt', { sessionId })).toMatchObject({ ok: true });
    expect(await c.call('interrupt', { sessionId: 'nope' })).toMatchObject({
      error: { code: 'not_found' },
    });
    const seqs = c.events().map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  it('sync replays after a seq, then responds, then streams live (no dup)', async () => {
    const s = await authed();
    const created = await s.c.call('session.create', { agentId: 'mock' });
    const { sessionId } = (created?.ok ? created.result : {}) as { sessionId: string };
    await s.c.call('prompt.send', { sessionId, text: 'hello' });
    await new Promise((r) => setTimeout(r, 20));
    const all = s.c.events();

    const other = s.make();
    await other.hello();
    const res = await other.call('sync', { sessionId, afterSeq: 2 });
    expect(res).toMatchObject({ ok: true, result: { lastSeq: all.length } });
    const resIndex = other.out.indexOf(res as Out);
    expect(other.out.slice(1, resIndex).map((e) => (e as ProtocolEvent).seq)).toEqual(
      all.slice(2).map((e) => e.seq),
    );
    // Re-sync replaces the subscription instead of doubling live events.
    await other.call('sync', { sessionId, afterSeq: all.length });
    await other.call('prompt.send', { sessionId, text: 'hello' });
    await new Promise((r) => setTimeout(r, 20));
    const live = other
      .events()
      .filter((e) => e.seq > all.length)
      .map((e) => e.seq);
    expect(new Set(live).size).toBe(live.length);
    expect(await other.call('sync', { sessionId: 'nope', afterSeq: 0 })).toMatchObject({
      error: { code: 'not_found' },
    });

    other.conn.dispose();
    const count = other.out.length;
    await s.c.call('prompt.send', { sessionId, text: 'hello' });
    await new Promise((r) => setTimeout(r, 20));
    expect(other.out.length).toBe(count);
  });

  it('reports unexpected failures as internal', async () => {
    const s = setup();
    const out: Out[] = [];
    const conn = new Connection({
      devices: s.devices,
      limiter: new FailureRateLimiter(),
      sessions: new SessionManager({ adapters: [], context, cwd: '/w' }),
      context: { ...context, search: () => Promise.reject(new Error('disk')) },
      log: silentLogger,
      remote: 'r',
      send: (m) => out.push(m),
      close: () => {},
    });
    await conn.handle(
      JSON.stringify({
        id: 'h',
        type: 'hello',
        data: {
          protocolVersion: PROTOCOL_VERSION,
          client: { name: 'x', version: '1' },
          token: s.paired.token,
        },
      }),
    );
    await conn.handle(JSON.stringify({ id: 'q', type: 'files.search', data: { query: '' } }));
    expect(out.at(-1)).toEqual({
      type: 'response',
      id: 'q',
      ok: false,
      error: { code: 'internal', message: 'internal error' },
    });
  });
});
