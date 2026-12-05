import { isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';

/** Hard rule 6 / ADR 0007: where the server may listen and whom it answers. */

export type AddressKind = 'loopback' | 'private' | 'wildcard' | 'public' | 'invalid';

export function classifyAddress(host: string): AddressKind {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost') return 'loopback';
  if (isIPv4(h)) return classifyV4(h);
  if (!isIPv6(h)) return 'invalid';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h)?.[1];
  if (mapped) return classifyV4(mapped);
  if (h === '::') return 'wildcard';
  if (h === '::1') return 'loopback';
  const first = Number.parseInt(h.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return 'private'; // fc00::/7 unique local (Tailscale: fd7a:115c:a1e0::/48)
  if ((first & 0xffc0) === 0xfe80) return 'private'; // fe80::/10 link-local
  return 'public';
}

function classifyV4(ip: string): AddressKind {
  const [a = 0, b = 0] = ip.split('.').map(Number);
  if (ip === '0.0.0.0') return 'wildcard';
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // 100.64/10 CGNAT, used by Tailscale
  if (a === 169 && b === 254) return 'private';
  return 'public';
}

/** Throws unless `host` is loopback/private, or `allowAllInterfaces` opts in to wildcard/public. */
export function assertBindable(host: string, allowAllInterfaces: boolean): AddressKind {
  const kind = classifyAddress(host);
  if (kind === 'invalid')
    throw new Error(`bind address must be an IP address or localhost: ${host}`);
  if ((kind === 'wildcard' || kind === 'public') && !allowAllInterfaces) {
    throw new Error(
      `refusing to bind ${host} (${kind}); bind loopback or a private interface, or opt in explicitly`,
    );
  }
  return kind;
}

/**
 * Host names the server answers to: loopback names, the bind address, extra names (e.g. a Tailscale
 * MagicDNS name) and, when bound to a wildcard, every local interface address. Checking `Host` blocks
 * DNS-rebinding attacks, where a hostile page resolves its own name to this machine.
 */
export function allowedHostnames(bindHost: string, extra: readonly string[] = []): Set<string> {
  const names = new Set(['localhost', '127.0.0.1', '::1', bindHost, ...extra].map(normalizeHost));
  if (classifyAddress(bindHost) === 'wildcard') {
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) names.add(normalizeHost(info.address));
    }
  }
  return names;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '');
}

/** Hostname part of a `Host` header (`name:port`, `[v6]:port`), lower-cased, or undefined. */
export function hostnameOf(hostHeader: string | undefined): string | undefined {
  if (!hostHeader) return undefined;
  try {
    return normalizeHost(new URL(`http://${hostHeader}`).hostname);
  } catch {
    return undefined;
  }
}

export function isAllowedHost(
  hostHeader: string | undefined,
  allowed: ReadonlySet<string>,
): boolean {
  const name = hostnameOf(hostHeader);
  return name !== undefined && allowed.has(name);
}

/**
 * Browsers always send `Origin` on WebSocket upgrades and cross-site POSTs, so a missing header means a
 * non-browser client (still subject to token auth). A present Origin must be same-origin with an
 * allowed `Host`, or be listed explicitly. `null` (sandboxed/file pages) is refused.
 */
export function isAllowedOrigin(
  origin: string | undefined,
  hostHeader: string | undefined,
  allowedHosts: ReadonlySet<string>,
  allowedOrigins: readonly string[] = [],
): boolean {
  if (origin === undefined) return true;
  if (allowedOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!hostHeader || url.host !== new URL(`${url.protocol}//${hostHeader}`).host) return false;
  } catch {
    return false;
  }
  return isAllowedHost(hostHeader, allowedHosts);
}

/** The minimal request shape `clientAddress` needs. */
export interface ClientRequestInfo {
  socket: { remoteAddress?: string | undefined };
  headers: Record<string, string | string[] | undefined>;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

/**
 * The address failures are counted against. Behind a tunnel (`trustProxy`) every request reaches the
 * server from loopback, so the proxy's view of the client is used instead: `CF-Connecting-IP`
 * (cloudflared), else the rightmost `X-Forwarded-For` entry, the only one the proxy itself appended.
 * Headers are ignored from non-loopback peers, which could forge them.
 */
export function clientAddress(req: ClientRequestInfo, trustProxy: boolean): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  if (!trustProxy || classifyAddress(peer) !== 'loopback') return peer;
  const cf = firstHeader(req.headers['cf-connecting-ip'])?.trim();
  if (cf && classifyAddress(cf) !== 'invalid') return cf;
  const xff = firstHeader(req.headers['x-forwarded-for']);
  const last = xff
    ?.split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .pop();
  if (last && classifyAddress(last) !== 'invalid') return last;
  return peer;
}
