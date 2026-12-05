import { isIPv4, isIPv6 } from 'node:net';
import { classifyAddress } from '@agent-bridge/server';

/** Shape of `os.networkInterfaces()` entries that matter here. */
interface NetInterface {
  address: string;
  family: string | number;
  internal: boolean;
}

export type Interfaces = Record<string, readonly NetInterface[] | undefined>;

export type CandidateKind = 'tailscale' | 'lan' | 'loopback';

export interface Candidate {
  kind: CandidateKind;
  address: string;
  iface: string;
}

/** Tailscale hands out 100.64.0.0/10 (CGNAT) and fd7a:115c:a1e0::/48. */
export function isTailscaleAddress(address: string): boolean {
  if (isIPv4(address)) {
    const [a = 0, b = 0] = address.split('.').map(Number);
    return a === 100 && b >= 64 && b <= 127;
  }
  return isIPv6(address) && address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

/**
 * Whether an interface is Tailscale's. 100.64.0.0/10 alone is not proof: it is also carrier-grade NAT
 * space (RFC 6598) that ISPs and hotspots hand out. Tailscale names its interface `tailscale0` (Linux)
 * or `Tailscale` (Windows); on macOS it is a generic `utun`, recognized by Tailscale's own IPv6 range
 * (fd7a:115c:a1e0::/48), which it assigns next to the IPv4 address.
 */
function isTailscaleInterface(name: string, list: readonly NetInterface[]): boolean {
  if (/tailscale/i.test(name)) return true;
  return list.some((i) => isIPv6(i.address) && isTailscaleAddress(i.address));
}

/**
 * Addresses a phone could use to reach this machine, best first: Tailscale (encrypted overlay), then
 * private LAN (plain HTTP — see SECURITY.md), then loopback. IPv4 before IPv6; link-local is skipped
 * because a URL to it needs a zone id.
 */
export function listCandidates(interfaces: Interfaces): Candidate[] {
  const out: Candidate[] = [];
  for (const [iface, list] of Object.entries(interfaces)) {
    const tailscale = isTailscaleInterface(iface, list ?? []);
    for (const info of list ?? []) {
      if (info.internal) continue;
      const address = info.address;
      if (address.toLowerCase().startsWith('fe80:') || address.startsWith('169.254.')) continue;
      // A bare 100.64/10 address elsewhere is carrier NAT: private (LAN), never labelled Tailscale.
      if (tailscale && isTailscaleAddress(address)) out.push({ kind: 'tailscale', address, iface });
      else if (classifyAddress(address) === 'private') out.push({ kind: 'lan', address, iface });
    }
  }
  const rank = (c: Candidate): number =>
    (c.kind === 'tailscale' ? 0 : 2) + (isIPv4(c.address) ? 0 : 1);
  out.sort((a, b) => rank(a) - rank(b));
  out.push({ kind: 'loopback', address: '127.0.0.1', iface: 'loopback' });
  return out;
}

export type BindChoice =
  | { ok: true; host: string; kind: CandidateKind | 'explicit' }
  | { ok: false; message: string };

/** Resolve the `bindAddress` setting against the machine's interfaces. */
export function chooseBind(setting: string, candidates: readonly Candidate[]): BindChoice {
  const first = (kind: CandidateKind): Candidate | undefined =>
    candidates.find((c) => c.kind === kind);
  switch (setting) {
    case 'auto': {
      const pick = first('tailscale') ?? first('loopback');
      return pick
        ? { ok: true, host: pick.address, kind: pick.kind }
        : { ok: true, host: '127.0.0.1', kind: 'loopback' };
    }
    case 'loopback':
      return { ok: true, host: '127.0.0.1', kind: 'loopback' };
    case 'tailscale':
    case 'lan': {
      const pick = first(setting);
      return pick
        ? { ok: true, host: pick.address, kind: pick.kind }
        : {
            ok: false,
            message:
              setting === 'tailscale'
                ? 'No Tailscale address found. Is Tailscale running and connected?'
                : 'No private LAN address found.',
          };
    }
    default:
      return { ok: true, host: setting, kind: 'explicit' };
  }
}

function urlHost(address: string): string {
  return address.includes(':') ? `[${address}]` : address;
}

/**
 * Base URL the phone should open. `pairingUrl` wins (e.g. `tailscale serve`); a wildcard bind uses the
 * best reachable interface; otherwise the bound address.
 */
export function phoneBaseUrl(opts: {
  host: string;
  port: number;
  pairingUrl?: string | undefined;
  candidates: readonly Candidate[];
}): string {
  if (opts.pairingUrl) return opts.pairingUrl;
  let host = opts.host;
  if (classifyAddress(host) === 'wildcard') {
    host = opts.candidates.find((c) => c.kind !== 'loopback')?.address ?? '127.0.0.1';
  }
  return `http://${urlHost(host)}:${opts.port}`;
}

/** The QR/link target. The code sits in the fragment so it never reaches a server log (see PWA). */
export function pairingLink(baseUrl: string, code: string): string {
  return `${baseUrl}/#pair=${encodeURIComponent(code)}`;
}

/** True when only this computer can open `baseUrl`. */
export function isLocalOnly(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return classifyAddress(host) === 'loopback';
  } catch {
    return false;
  }
}
