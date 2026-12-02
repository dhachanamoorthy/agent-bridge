import { describe, expect, it, vi } from 'vitest';
import { guessDeviceName, pairDevice, pairingCodeFromHash } from './api.js';

const reply = (status: number, body: unknown) =>
  vi.fn(
    async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
  );

describe('pairingCodeFromHash', () => {
  it('reads #pair=CODE', () => {
    expect(pairingCodeFromHash('#pair=ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(pairingCodeFromHash('#x=1&pair= abc ')).toBe('abc');
    expect(pairingCodeFromHash('#pair=')).toBeUndefined();
    expect(pairingCodeFromHash('')).toBeUndefined();
  });
});

describe('guessDeviceName', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone'],
    ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 'iPad'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9)', 'Android phone'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'Browser'],
  ])('%s -> %s', (ua, name) => {
    expect(guessDeviceName(ua)).toBe(name);
  });
});

describe('pairDevice', () => {
  it('posts the trimmed code and returns credentials', async () => {
    const fetchFn = reply(200, { deviceId: 'd1', token: 'ab1_x', protocolVersion: '0.2.0' });
    const result = await pairDevice(fetchFn, ' abcd ', '  ');
    expect(result).toEqual({ ok: true, credentials: { deviceId: 'd1', token: 'ab1_x' } });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/pair');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    expect(JSON.parse(String(init.body))).toEqual({ code: 'abcd', deviceName: 'Device' });
  });

  it.each([
    [401, /invalid or has expired/],
    [429, /Too many attempts/],
    [403, /not allowed/],
    [400, /Enter the pairing code/],
    [500, /HTTP 500/],
  ])('maps HTTP %i to a message', async (status, message) => {
    const result = await pairDevice(reply(status, 'nope'), 'c', 'n');
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
  });

  it('reports network failures and malformed replies', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await pairDevice(offline, 'c', 'n')).toMatchObject({ message: /Cannot reach/ });
    expect(await pairDevice(reply(200, 'not json'), 'c', 'n')).toMatchObject({
      message: /Unexpected reply/,
    });
    expect(await pairDevice(reply(200, { deviceId: 1 }), 'c', 'n')).toMatchObject({ ok: false });
  });
});
