import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFsContextService } from '@agent-bridge/context';
import {
  PROTOCOL_VERSION,
  type ProtocolEvent,
  parseServerMessage,
  type Response,
} from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { DeviceRegistry } from './auth.js';
import { loadChildAdapter } from './child/adapter.js';
import { CloseCode } from './connection.js';
import { type RunningServer, type ServerOptions, startServer } from './server.js';
import { SessionManager } from './sessions.js';

let dir: string;
let devices: DeviceRegistry;
let sessions: SessionManager;
let server: RunningServer;
let base: Omit<ServerOptions, 'devices'> & { devices: DeviceRegistry };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ab-server-'));
  const ws = join(dir, 'workspace');
  const web = join(dir, 'web');
  await mkdir(join(web, 'assets'), { recursive: true });
  await mkdir(ws);
  await writeFile(join(ws, 'app.ts'), 'export const app = 1;\n');
  await writeFile(join(dir, 'secret.txt'), 'top secret');
  await writeFile(join(web, 'index.html'), '<!doctype html><title>PWA</title>');
  await writeFile(join(web, 'assets', 'app.js'), 'console.log(1)');
  await writeFile(join(web, 'data.bin'), 'x');

  const context = createFsContextService({ roots: [{ name: 'workspace', path: ws }] });
  const mock = await loadChildAdapter({
    module: import.meta.resolve('@agent-bridge/adapter-mock'),
    exportName: 'createMockAdapter',
    options: { timeScale: 0.02 },
  });
  devices = new DeviceRegistry();
  sessions = new SessionManager({ adapters: [mock], context, cwd: ws, logDir: dir });
  base = { devices, sessions, context, staticDir: web, rateLimit: { maxFailures: 50 } };
  server = await startServer(base);
});

afterAll(async () => {
  await server.close();
  await sessions.dispose();
  await rm(dir, { recursive: true, force: true });
});

function pair(): string {
  const paired = devices.pair(devices.createPairingCode().code, 'test');
  if (!paired) throw new Error('pairing failed');
  return paired.token;
}

/** Raw HTTP so tests can send arbitrary Host/Origin headers. */
function http(
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; port?: number } = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: opts.port ?? server.port,
        path,
        method: opts.method ?? 'GET',
        headers: opts.headers,
      },
      (res) => {
        let body = '';
        res.on('data', (c: Buffer) => (body += c.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

interface Client {
  ws: WebSocket;
  events: ProtocolEvent[];
  call(type: string, data?: unknown): Promise<Response>;
  until(pred: (e: ProtocolEvent) => boolean): Promise<ProtocolEvent>;
  closed: Promise<number>;
}

function connect(
  opts: { origin?: string; path?: string; autoPong?: boolean; url?: string } = {},
): Promise<Client> {
  const ws = new WebSocket(
    `${(opts.url ?? server.url).replace('http', 'ws')}${opts.path ?? '/ws'}`,
    {
      ...(opts.origin ? { origin: opts.origin } : {}),
      autoPong: opts.autoPong ?? true,
    },
  );
  const events: ProtocolEvent[] = [];
  const pending = new Map<string, (r: Response) => void>();
  const watchers: { pred: (e: ProtocolEvent) => boolean; resolve: (e: ProtocolEvent) => void }[] =
    [];
  let n = 0;
  ws.on('message', (data) => {
    const msg = parseServerMessage(JSON.parse(data.toString()));
    if (msg.kind === 'response') pending.get(msg.response.id)?.(msg.response);
    if (msg.kind !== 'event') return;
    events.push(msg.event);
    for (const w of watchers.splice(0)) {
      if (w.pred(msg.event)) w.resolve(msg.event);
      else watchers.push(w);
    }
  });
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  const client: Client = {
    ws,
    events,
    closed,
    call: (type, data = {}) =>
      new Promise((resolve) => {
        const id = `r${++n}`;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, type, data }));
      }),
    until: (pred) => {
      const found = events.find(pred);
      return found
        ? Promise.resolve(found)
        : new Promise((resolve) => watchers.push({ pred, resolve }));
    },
  };
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(client));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

async function authed(): Promise<Client> {
  const c = await connect();
  const res = await c.call('hello', {
    protocolVersion: PROTOCOL_VERSION,
    client: { name: 'test', version: '1' },
    token: pair(),
  });
  expect(res.ok).toBe(true);
  return c;
}

const idle = (e: ProtocolEvent) => e.type === 'status' && e.data.state === 'idle';

describe('listener rules (hard rule 6)', () => {
  it('refuses wildcard and public binds unless opted in', async () => {
    await expect(startServer({ ...base, host: '0.0.0.0' })).rejects.toThrow(/refusing/);
    await expect(startServer({ ...base, host: '8.8.8.8' })).rejects.toThrow(/refusing/);
    const open = await startServer({ ...base, host: '0.0.0.0', allowAllInterfaces: true });
    expect(open.url).toMatch(/^http:\/\/0\.0\.0\.0:\d+$/);
    await open.close();
  });

  it('answers only to known Host names (DNS rebinding)', async () => {
    expect((await http('/', { headers: { Host: 'evil.example' } })).status).toBe(421);
    await expect(
      connect({ url: server.url.replace('127.0.0.1', 'localhost') }),
    ).resolves.toBeDefined();
  });

  it('learns new host names at runtime (tunnel URLs)', async () => {
    const tunneled = await startServer(base);
    const headers = { Host: 'abc-def.trycloudflare.com' };
    expect((await http('/', { headers, port: tunneled.port })).status).toBe(421);
    tunneled.allowHostname('abc-def.trycloudflare.com');
    expect((await http('/', { headers, port: tunneled.port })).status).toBe(200);
    await tunneled.close();
  });

  it('rejects cross-origin WebSocket upgrades and wrong paths', async () => {
    await expect(connect({ origin: 'http://evil.example' })).rejects.toThrow('HTTP 403');
    await expect(connect({ path: '/socket' })).rejects.toThrow('HTTP 404');
    const same = await connect({ origin: server.url });
    same.ws.close();
  });

  it('sends security headers and never CORS headers', async () => {
    const res = await http('/', { headers: { Origin: 'http://evil.example' } });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('static PWA', () => {
  it.each([
    ['/', 200, '<title>PWA</title>'],
    ['/chat/123', 200, '<title>PWA</title>'],
    ['/assets/app.js', 200, 'console.log(1)'],
    ['/data.bin', 200, 'x'],
    ['/missing.js', 404, 'Not found'],
    ['/../secret.txt', 404, ''],
    ['/%2e%2e/secret.txt', 404, 'Not found'],
    ['/..%2fsecret.txt', 404, 'Not found'],
    ['/%00', 400, 'Bad request'],
    ['/%E0%A4%A', 400, 'Bad request'],
    ['/api/nope', 404, 'Not found'],
  ])('GET %s -> %i', async (path, status, body) => {
    const res = await http(path);
    expect(res.status).toBe(status);
    if (path === '/../secret.txt') expect(res.body).not.toContain('top secret');
    else expect(res.body).toContain(body);
  });

  it('caches hashed assets, revalidates the rest, answers HEAD and refuses other methods', async () => {
    expect((await http('/assets/app.js')).headers['cache-control']).toContain('immutable');
    expect((await http('/')).headers['cache-control']).toBe('no-cache');
    const head = await http('/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
    expect((await http('/', { method: 'DELETE' })).status).toBe(405);
  });

  it('shows a notice without a PWA build', async () => {
    const { staticDir: _omit, ...withoutPwa } = base;
    const bare = await startServer(withoutPwa);
    expect((await http('/', { port: bare.port })).body).toBe('Agent Bridge server');
    expect((await http('/x', { port: bare.port })).status).toBe(404);
    await bare.close();
  });
});

describe('pairing over HTTP', () => {
  const post = (body: unknown, headers: Record<string, string> = {}, port?: number) =>
    http('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      ...(port ? { port } : {}),
    });

  it('exchanges a code for a working token, once', async () => {
    const { code } = devices.createPairingCode();
    const res = await post({ code, deviceName: 'Pixel' }, { Origin: server.url });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = JSON.parse(res.body) as {
      token: string;
      deviceId: string;
      protocolVersion: string;
    };
    expect(body.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(devices.verify(body.token)?.name).toBe('Pixel');
    expect((await post({ code })).status).toBe(401);
  });

  it('validates method, origin and body', async () => {
    expect((await http('/api/pair')).status).toBe(405);
    expect((await post({ code: 'x' }, { Origin: 'http://evil.example' })).status).toBe(403);
    expect((await post('nope')).status).toBe(400);
    expect((await post([1])).status).toBe(400);
    expect((await post({ code: 7 })).status).toBe(400);
    expect((await post({ code: 'x'.repeat(5000) })).status).toBe(400);
  });

  it('rate-limits failed attempts', async () => {
    const strict = await startServer({ ...base, rateLimit: { maxFailures: 2 } });
    expect((await post({ code: 'AAAA2222' }, {}, strict.port)).status).toBe(401);
    expect((await post({ code: 'AAAA2222' }, {}, strict.port)).status).toBe(401);
    const { code } = devices.createPairingCode();
    expect((await post({ code }, {}, strict.port)).status).toBe(429);
    await expect(connect({ url: strict.url })).rejects.toThrow('HTTP 429');
    await strict.close();
  });

  it('behind a trusted proxy, limits each forwarded client separately', async () => {
    const proxied = await startServer({ ...base, rateLimit: { maxFailures: 2 }, trustProxy: true });
    const from = (ip: string) => ({ 'X-Forwarded-For': `6.6.6.6, ${ip}` });
    expect((await post({ code: 'AAAA2222' }, from('203.0.113.1'), proxied.port)).status).toBe(401);
    expect((await post({ code: 'AAAA2222' }, from('203.0.113.1'), proxied.port)).status).toBe(401);
    expect((await post({ code: 'AAAA2222' }, from('203.0.113.1'), proxied.port)).status).toBe(429);
    const { code } = devices.createPairingCode();
    expect((await post({ code }, from('198.51.100.7'), proxied.port)).status).toBe(200);
    await proxied.close();
  });
});

describe('WebSocket sessions', () => {
  it('closes sockets that never authenticate', async () => {
    const quick = await startServer({ ...base, helloTimeoutMs: 50 });
    const c = await connect({ url: quick.url });
    expect(await c.closed).toBe(CloseCode.unauthorized);
    await quick.close();
  });

  it('runs a prompt with host-resolved context through the child-process agent', async () => {
    const c = await authed();
    const agents = await c.call('agents.list');
    expect(agents).toMatchObject({ ok: true, result: { agents: [{ id: 'mock' }] } });
    const created = await c.call('session.create', { agentId: 'mock' });
    if (!created.ok) throw new Error('create failed');
    const { sessionId } = created.result as { sessionId: string };

    const rejected = await c.call('prompt.send', {
      sessionId,
      text: 'hi',
      context: [{ kind: 'file', path: '../secret.txt' }],
    });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'bad_request' } });

    const sent = await c.call('prompt.send', {
      sessionId,
      text: 'hello',
      context: [{ kind: 'file', path: 'app.ts' }],
    });
    expect(sent.ok).toBe(true);
    await c.until(idle);
    const text = c.events
      .flatMap((e) =>
        e.type === 'message.delta' && e.data.role === 'assistant' ? [e.data.text] : [],
      )
      .join('');
    expect(text).toContain('Context: app.ts');
    expect(await c.call('files.search', { query: 'app' })).toMatchObject({
      result: { files: [{ path: 'app.ts' }] },
    });
    c.ws.close();
  });

  it('reconnect + sync loses and duplicates nothing (hard rule 4)', async () => {
    const a = await authed();
    const created = await a.call('session.create', { agentId: 'mock' });
    const { sessionId } = (created.ok ? created.result : {}) as { sessionId: string };
    await a.call('prompt.send', { sessionId, text: 'slow-stream' });
    await a.until((e) => e.type === 'message.delta' && e.data.role === 'assistant');
    // Drop the socket mid-stream.
    a.ws.terminate();
    const seen = a.events.at(-1)?.seq ?? 0;

    const b = await authed();
    const res = await b.call('sync', { sessionId, afterSeq: seen });
    expect(res.ok).toBe(true);
    await b.until(idle);

    const received = [...a.events.filter((e) => e.seq <= seen), ...b.events];
    const seqs = received.map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));

    // A full replay from 0 (served from ring + JSONL) matches what the reconnecting client assembled.
    const c = await authed();
    await c.call('sync', { sessionId, afterSeq: 0 });
    expect(c.events.slice(0, received.length)).toEqual(received);
    b.ws.close();
    c.ws.close();
  });

  it('closes live connections of a revoked device', async () => {
    const c = await connect();
    const token = pair();
    await c.call('hello', {
      protocolVersion: PROTOCOL_VERSION,
      client: { name: 't', version: '1' },
      token,
    });
    const device = devices.verify(token);
    devices.revoke(device?.id ?? '');
    expect(await c.closed).toBe(CloseCode.unauthorized);
  });

  it('drops clients that stop answering pings', async () => {
    const hb = await startServer({ ...base, heartbeatMs: 30 });
    const c = await connect({ url: hb.url, autoPong: false });
    expect(await c.closed).toBe(1006);
    const alive = await connect({ url: hb.url });
    await new Promise((r) => setTimeout(r, 100));
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
    alive.ws.binaryType = 'nodebuffer';
    alive.ws.send(Buffer.from([1, 2]), { binary: true });
    await hb.close();
    expect(await alive.closed).toBe(1001);
  });
});
