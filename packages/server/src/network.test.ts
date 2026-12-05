import { describe, expect, it } from 'vitest';
import {
  allowedHostnames,
  assertBindable,
  classifyAddress,
  clientAddress,
  hostnameOf,
  isAllowedHost,
  isAllowedOrigin,
} from './network.js';

describe('classifyAddress', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.8.9.10', 'loopback'],
    ['localhost', 'loopback'],
    ['::1', 'loopback'],
    ['[::1]', 'loopback'],
    ['10.1.2.3', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['172.32.0.1', 'public'],
    ['192.168.1.20', 'private'],
    ['100.101.102.103', 'private'],
    ['100.128.0.1', 'public'],
    ['169.254.1.1', 'private'],
    ['fd7a:115c:a1e0::1', 'private'],
    ['fe80::1', 'private'],
    ['::ffff:192.168.1.2', 'private'],
    ['0.0.0.0', 'wildcard'],
    ['::', 'wildcard'],
    ['8.8.8.8', 'public'],
    ['2001:db8::1', 'public'],
    ['example.com', 'invalid'],
  ])('%s is %s', (host, kind) => {
    expect(classifyAddress(host)).toBe(kind);
  });
});

describe('assertBindable', () => {
  it('allows loopback/private, refuses wildcard/public without opt-in, never invalid', () => {
    expect(assertBindable('127.0.0.1', false)).toBe('loopback');
    expect(assertBindable('100.64.0.1', false)).toBe('private');
    expect(() => assertBindable('0.0.0.0', false)).toThrow(/refusing/);
    expect(() => assertBindable('8.8.8.8', false)).toThrow(/refusing/);
    expect(assertBindable('0.0.0.0', true)).toBe('wildcard');
    expect(() => assertBindable('my-host', true)).toThrow(/IP address/);
  });
});

describe('host and origin checks', () => {
  const hosts = allowedHostnames('100.64.0.5', ['box.tail1234.ts.net']);

  it('knows loopback names, the bind address and extras', () => {
    expect([...hosts]).toEqual(
      expect.arrayContaining([
        'localhost',
        '127.0.0.1',
        '::1',
        '100.64.0.5',
        'box.tail1234.ts.net',
      ]),
    );
    expect(allowedHostnames('0.0.0.0').size).toBeGreaterThan(3);
  });

  it.each([
    ['127.0.0.1:4000', true],
    ['LOCALHOST:4000', true],
    ['[::1]:4000', true],
    ['box.tail1234.ts.net', true],
    ['evil.example:4000', false],
    [undefined, false],
    ['bad host', false],
  ])('Host %j allowed = %s', (host, ok) => {
    expect(isAllowedHost(host, hosts)).toBe(ok);
  });

  it('parses host headers', () => {
    expect(hostnameOf('[fd7a::1]:80')).toBe('fd7a::1');
    expect(hostnameOf('a b')).toBeUndefined();
  });

  it.each([
    [undefined, '127.0.0.1:4000', true, 'non-browser client'],
    ['http://127.0.0.1:4000', '127.0.0.1:4000', true, 'same origin'],
    ['https://box.tail1234.ts.net', 'box.tail1234.ts.net', true, 'same origin via TLS proxy'],
    ['http://127.0.0.1:5173', '127.0.0.1:4000', false, 'other port'],
    ['http://localhost:5173', '127.0.0.1:4000', true, 'explicitly allowed'],
    ['http://evil.example:4000', 'evil.example:4000', false, 'DNS rebinding'],
    ['http://evil.example', '127.0.0.1:4000', false, 'cross site'],
    ['null', '127.0.0.1:4000', false, 'opaque origin'],
    ['file://x', 'x', false, 'non-http scheme'],
    ['http://127.0.0.1:4000', undefined, false, 'missing Host'],
    ['http://127.0.0.1:4000', 'bad host', false, 'malformed Host'],
  ])('Origin %j / Host %j -> %s (%s)', (origin, host, ok, _why) => {
    expect(isAllowedOrigin(origin, host, hosts, ['http://localhost:5173'])).toBe(ok);
  });
});

describe('clientAddress', () => {
  const req = (peer: string | undefined, headers: Record<string, string | string[]> = {}) => ({
    socket: { remoteAddress: peer },
    headers,
  });

  it('uses the socket address unless a proxy is trusted', () => {
    expect(clientAddress(req('127.0.0.1', { 'x-forwarded-for': '1.2.3.4' }), false)).toBe(
      '127.0.0.1',
    );
    expect(clientAddress(req(undefined), false)).toBe('unknown');
  });

  it('ignores forwarding headers from non-loopback peers', () => {
    expect(clientAddress(req('100.64.0.5', { 'x-forwarded-for': '1.2.3.4' }), true)).toBe(
      '100.64.0.5',
    );
  });

  it('prefers CF-Connecting-IP, then the rightmost X-Forwarded-For entry', () => {
    expect(
      clientAddress(
        req('127.0.0.1', { 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1' }),
        true,
      ),
    ).toBe('9.9.9.9');
    expect(clientAddress(req('::1', { 'x-forwarded-for': 'spoofed, 2.2.2.2 ' }), true)).toBe(
      '2.2.2.2',
    );
    expect(clientAddress(req('127.0.0.1', { 'x-forwarded-for': ['a', '3.3.3.3'] }), true)).toBe(
      '3.3.3.3',
    );
  });

  it('falls back to the peer when headers are missing or not addresses', () => {
    expect(clientAddress(req('127.0.0.1'), true)).toBe('127.0.0.1');
    expect(clientAddress(req('127.0.0.1', { 'x-forwarded-for': 'garbage' }), true)).toBe(
      '127.0.0.1',
    );
    expect(clientAddress(req('127.0.0.1', { 'cf-connecting-ip': 'nope' }), true)).toBe('127.0.0.1');
  });
});
