import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { ContextService } from '@agent-bridge/context';
import { PROTOCOL_VERSION } from '@agent-bridge/protocol';
import { type WebSocket, WebSocketServer } from 'ws';
import type { DeviceRegistry } from './auth.js';
import { CloseCode, Connection } from './connection.js';
import { type Logger, silentLogger } from './logger.js';
import {
  allowedHostnames,
  assertBindable,
  clientAddress,
  isAllowedHost,
  isAllowedOrigin,
} from './network.js';
import { FailureRateLimiter, type RateLimiterOptions } from './rate-limit.js';
import type { SessionManager } from './sessions.js';
import { securityHeaders, sendText, serveStatic } from './static.js';

export interface ServerOptions {
  devices: DeviceRegistry;
  sessions: SessionManager;
  context: ContextService;
  /** Bind address. Default `127.0.0.1`. Must be loopback/private unless `allowAllInterfaces`. */
  host?: string;
  /** Default 0 (pick a free port). */
  port?: number;
  /** Explicit opt-in to bind a wildcard (`0.0.0.0`, `::`) or public address. */
  allowAllInterfaces?: boolean;
  /** Extra names this server is reached by, e.g. a Tailscale MagicDNS name. */
  hostnames?: readonly string[];
  /** Extra exact origins allowed to open the WebSocket (e.g. a Vite dev server). */
  allowedOrigins?: readonly string[];
  /** PWA build directory. Without it, `/` returns a short notice. */
  staticDir?: string;
  log?: Logger;
  rateLimit?: RateLimiterOptions;
  /** Close sockets that have not authenticated within this time. Default 10 s. */
  helloTimeoutMs?: number;
  /** Ping interval; a socket that misses one pong is dropped. Default 30 s. */
  heartbeatMs?: number;
  /** Largest accepted WebSocket frame. Default 1 MiB. */
  maxPayloadBytes?: number;
  /**
   * Behind a local tunnel/reverse proxy: take the client address for rate limiting from the proxy's
   * headers on loopback connections. Only enable it when the server is bound to loopback.
   */
  trustProxy?: boolean;
}

export interface RunningServer {
  host: string;
  port: number;
  /** Base URL, e.g. `http://127.0.0.1:4321`. */
  url: string;
  /** Also answer to this host name from now on, e.g. a tunnel URL learned after start. */
  allowHostname(name: string): void;
  close(): Promise<void>;
}

const MAX_PAIR_BODY = 4096;

/** Start the HTTP + WebSocket server (`/api/pair`, `/ws`, static PWA). */
export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  assertBindable(host, opts.allowAllInterfaces ?? false);
  const log = opts.log ?? silentLogger;
  const hosts = allowedHostnames(host, opts.hostnames);
  const limiter = new FailureRateLimiter(opts.rateLimit);
  const helloTimeoutMs = opts.helloTimeoutMs ?? 10_000;
  const trustProxy = opts.trustProxy ?? false;
  const connections = new Map<WebSocket, { conn: Connection; alive: boolean }>();

  const http = createServer((req, res) => {
    securityHeaders(res);
    handleHttp(req, res).catch((e: unknown) => {
      log.error('http handler failed', { error: e });
      if (!res.headersSent) sendText(res, 500, 'Internal error');
      else res.destroy();
    });
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedHost(req.headers.host, hosts)) {
      sendText(res, 421, 'Misdirected request');
      return;
    }
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/api/pair') {
      await handlePair(req, res);
      return;
    }
    if (path.startsWith('/api/') || path === '/ws') {
      sendText(res, 404, 'Not found');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method not allowed');
      return;
    }
    if (!opts.staticDir) {
      sendText(res, path === '/' ? 200 : 404, path === '/' ? 'Agent Bridge server' : 'Not found');
      return;
    }
    await serveStatic(req, res, opts.staticDir);
  }

  /** POST {code, deviceName} -> {deviceId, token, protocolVersion}. Unauthenticated but code-gated. */
  async function handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const remote = clientAddress(req, trustProxy);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendText(res, 405, 'Method not allowed');
      return;
    }
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, hosts, opts.allowedOrigins)) {
      sendText(res, 403, 'Forbidden origin');
      return;
    }
    if (limiter.isBlocked(remote)) {
      sendText(res, 429, 'Too many attempts');
      return;
    }
    const body = await readJson(req, MAX_PAIR_BODY);
    const code = body && typeof body.code === 'string' ? body.code : undefined;
    const name = body && typeof body.deviceName === 'string' ? body.deviceName : 'Device';
    if (!code) {
      sendText(res, 400, 'Expected JSON {"code": string, "deviceName"?: string}');
      return;
    }
    const paired = opts.devices.pair(code, name);
    if (!paired) {
      limiter.fail(remote);
      log.warn('pairing failed', { remote });
      sendText(res, 401, 'Invalid or expired pairing code');
      return;
    }
    limiter.succeed(remote);
    log.info('device paired', { deviceId: paired.device.id, name: paired.device.name });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        deviceId: paired.device.id,
        token: paired.token,
        protocolVersion: PROTOCOL_VERSION,
      }),
    );
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: opts.maxPayloadBytes ?? 1024 * 1024,
  });

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: number, text: string): void => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (!isAllowedHost(req.headers.host, hosts)) return reject(421, 'Misdirected Request');
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, hosts, opts.allowedOrigins)) {
      log.warn('websocket origin rejected', { origin: req.headers.origin });
      return reject(403, 'Forbidden');
    }
    if (path !== '/ws') return reject(404, 'Not Found');
    if (limiter.isBlocked(clientAddress(req, trustProxy))) {
      return reject(429, 'Too Many Requests');
    }
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws, req));
  });

  function accept(ws: WebSocket, req: IncomingMessage): void {
    const remote = clientAddress(req, trustProxy);
    const conn = new Connection({
      devices: opts.devices,
      limiter,
      sessions: opts.sessions,
      context: opts.context,
      log: log.child({ remote }),
      remote,
      send: (msg) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
      close: (code, reason) => ws.close(code, reason),
    });
    const entry = { conn, alive: true };
    connections.set(ws, entry);
    const helloTimer = setTimeout(() => {
      if (!conn.device) conn.close(CloseCode.unauthorized, 'hello timeout');
    }, helloTimeoutMs);
    // Frames are handled strictly in order, so a command never overtakes the one before it.
    let queue = Promise.resolve();
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = data.toString();
      queue = queue.then(() => conn.handle(text));
    });
    ws.on('pong', () => {
      entry.alive = true;
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      conn.dispose();
      connections.delete(ws);
    });
    ws.on('error', (e) => log.warn('websocket error', { error: e }));
  }

  const heartbeat = setInterval(() => {
    for (const [ws, entry] of connections) {
      if (!entry.alive) {
        ws.terminate();
        continue;
      }
      entry.alive = false;
      ws.ping();
    }
  }, opts.heartbeatMs ?? 30_000);

  const stopRevokeWatch = opts.devices.onRevoke((deviceId) => {
    for (const { conn } of connections.values()) {
      if (conn.device?.id === deviceId) conn.close(CloseCode.unauthorized, 'device revoked');
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port ?? 0, host, () => {
      http.off('error', reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  log.info('server listening', { host, port });

  return {
    host,
    port,
    url: `http://${urlHost}:${port}`,
    allowHostname(name) {
      for (const h of allowedHostnames(host, [name])) hosts.add(h);
    },
    async close() {
      clearInterval(heartbeat);
      stopRevokeWatch();
      for (const ws of connections.keys()) ws.close(1001, 'server shutting down');
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

async function readJson(
  req: IncomingMessage,
  limit: number,
): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return undefined;
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
