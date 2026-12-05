import { describe, expect, it } from 'vitest';
import {
  chooseBind,
  type Interfaces,
  isLocalOnly,
  isTailscaleAddress,
  listCandidates,
  pairingLink,
  phoneBaseUrl,
} from './network.js';

const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal });
const v6 = (address: string) => ({ address, family: 'IPv6', internal: false });

const machine: Interfaces = {
  lo0: [v4('127.0.0.1', true), { address: '::1', family: 'IPv6', internal: true }],
  en0: [v4('192.168.1.20'), v6('fe80::1'), v4('169.254.3.4'), v4('8.8.8.8')],
  utun4: [v6('fd7a:115c:a1e0::abcd'), v4('100.101.102.103')],
  docker0: undefined,
};

describe('isTailscaleAddress', () => {
  it.each([
    ['100.64.0.1', true],
    ['100.127.255.255', true],
    ['100.128.0.1', false],
    ['100.63.0.1', false],
    ['fd7a:115c:a1e0::1', true],
    ['FD7A:115C:A1E0:ab::1', true],
    ['fd00::1', false],
    ['hostname', false],
  ])('%s -> %s', (address, expected) => {
    expect(isTailscaleAddress(address)).toBe(expected);
  });
});

describe('listCandidates', () => {
  it('ranks Tailscale (IPv4 first), then LAN, then loopback; skips link-local and public', () => {
    expect(listCandidates(machine)).toEqual([
      { kind: 'tailscale', address: '100.101.102.103', iface: 'utun4' },
      { kind: 'tailscale', address: 'fd7a:115c:a1e0::abcd', iface: 'utun4' },
      { kind: 'lan', address: '192.168.1.20', iface: 'en0' },
      { kind: 'loopback', address: '127.0.0.1', iface: 'loopback' },
    ]);
  });

  it('does not mistake carrier-grade NAT (100.64/10) for Tailscale', () => {
    // An ISP or hotspot hands out 100.72.x.x directly; no Tailscale here.
    expect(listCandidates({ wwan0: [v4('100.72.1.2')] })).toEqual([
      { kind: 'lan', address: '100.72.1.2', iface: 'wwan0' },
      { kind: 'loopback', address: '127.0.0.1', iface: 'loopback' },
    ]);
    expect(chooseBind('auto', listCandidates({ wwan0: [v4('100.72.1.2')] }))).toMatchObject({
      host: '127.0.0.1',
      kind: 'loopback',
    });
  });

  it('recognizes Tailscale by interface name (Linux, Windows) without IPv6', () => {
    expect(listCandidates({ tailscale0: [v4('100.80.1.1')] })[0]).toEqual({
      kind: 'tailscale',
      address: '100.80.1.1',
      iface: 'tailscale0',
    });
    expect(listCandidates({ Tailscale: [v4('100.80.1.2')] })[0]?.kind).toBe('tailscale');
  });

  it('always offers loopback', () => {
    expect(listCandidates({})).toEqual([
      { kind: 'loopback', address: '127.0.0.1', iface: 'loopback' },
    ]);
  });
});

describe('chooseBind', () => {
  const all = listCandidates(machine);
  const lanOnly = listCandidates({ en0: [v4('10.0.0.5')] });

  it('auto prefers Tailscale and never picks plain LAN', () => {
    expect(chooseBind('auto', all)).toEqual({
      ok: true,
      host: '100.101.102.103',
      kind: 'tailscale',
    });
    expect(chooseBind('auto', lanOnly)).toEqual({ ok: true, host: '127.0.0.1', kind: 'loopback' });
    expect(chooseBind('auto', [])).toEqual({ ok: true, host: '127.0.0.1', kind: 'loopback' });
  });

  it('honours explicit choices', () => {
    expect(chooseBind('loopback', all)).toMatchObject({ host: '127.0.0.1' });
    expect(chooseBind('lan', all)).toMatchObject({ host: '192.168.1.20', kind: 'lan' });
    expect(chooseBind('10.1.2.3', all)).toEqual({ ok: true, host: '10.1.2.3', kind: 'explicit' });
  });

  it('explains a missing interface', () => {
    expect(chooseBind('tailscale', lanOnly)).toMatchObject({ ok: false, message: /Tailscale/ });
    expect(chooseBind('lan', listCandidates({}))).toMatchObject({ ok: false, message: /LAN/ });
  });
});

describe('phoneBaseUrl / pairingLink / isLocalOnly', () => {
  const candidates = listCandidates(machine);

  it('uses the bound address, brackets IPv6, prefers pairingUrl', () => {
    expect(phoneBaseUrl({ host: '100.101.102.103', port: 7420, candidates })).toBe(
      'http://100.101.102.103:7420',
    );
    expect(phoneBaseUrl({ host: 'fd7a:115c:a1e0::abcd', port: 1, candidates })).toBe(
      'http://[fd7a:115c:a1e0::abcd]:1',
    );
    expect(
      phoneBaseUrl({ host: '127.0.0.1', port: 1, pairingUrl: 'https://box.ts.net', candidates }),
    ).toBe('https://box.ts.net');
  });

  it('replaces a wildcard bind with the best reachable address', () => {
    expect(phoneBaseUrl({ host: '0.0.0.0', port: 9, candidates })).toBe('http://100.101.102.103:9');
    expect(phoneBaseUrl({ host: '::', port: 9, candidates: listCandidates({}) })).toBe(
      'http://127.0.0.1:9',
    );
  });

  it('puts the code in the fragment', () => {
    expect(pairingLink('https://box.ts.net', 'AB CD')).toBe('https://box.ts.net/#pair=AB%20CD');
  });

  it('detects loopback-only URLs', () => {
    expect(isLocalOnly('http://127.0.0.1:7420')).toBe(true);
    expect(isLocalOnly('http://[::1]:7420')).toBe(true);
    expect(isLocalOnly('http://localhost:7420')).toBe(true);
    expect(isLocalOnly('https://box.ts.net')).toBe(false);
    expect(isLocalOnly('http://100.64.0.1:7420')).toBe(false);
    expect(isLocalOnly('nonsense')).toBe(false);
  });
});
