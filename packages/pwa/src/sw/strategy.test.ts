import { describe, expect, it, vi } from 'vitest';
import { respond, SHELL_URL, strategyFor } from './strategy.js';

const origin = 'https://host.ts.net';
const req = (path: string, method = 'GET') => ({ url: `${origin}${path}`, method });

describe('strategyFor', () => {
  it('never caches the API, the socket, other origins or non-GET', () => {
    expect(strategyFor(req('/api/pair', 'POST'), origin)).toBe('network-only');
    expect(strategyFor(req('/api/x'), origin)).toBe('network-only');
    expect(strategyFor(req('/api'), origin)).toBe('network-only');
    expect(strategyFor(req('/ws'), origin)).toBe('network-only');
    expect(strategyFor(req('/ws/x'), origin)).toBe('network-only');
    expect(strategyFor({ url: 'https://cdn.example/a.js', method: 'GET' }, origin)).toBe(
      'network-only',
    );
  });

  it('serves hashed assets cache-first and everything else network-first', () => {
    expect(strategyFor(req('/assets/index-abc.js'), origin)).toBe('cache-first');
    expect(strategyFor(req('/'), origin)).toBe('network-first');
    expect(strategyFor(req('/manifest.webmanifest'), origin)).toBe('network-first');
    expect(strategyFor(req('/wsx'), origin)).toBe('network-first');
  });
});

function fakeCache() {
  const data = new Map<string, Response>();
  const key = (r: Request | string) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  return {
    data,
    match: vi.fn(async (r: Request | string) => data.get(key(r))?.clone()),
    put: vi.fn(async (r: Request | string, res: Response) => void data.set(key(r), res)),
  };
}

describe('respond', () => {
  const asset = () => new Request(`${origin}/assets/a.js`);

  it('cache-first: fetches and stores once, then serves from cache', async () => {
    const cache = fakeCache();
    const fetch = vi.fn(async () => new Response('js'));
    const deps = { fetch, open: async () => cache };
    expect(await (await respond(asset(), 'cache-first', false, deps)).text()).toBe('js');
    expect(await (await respond(asset(), 'cache-first', false, deps)).text()).toBe('js');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('never stores error responses', async () => {
    const cache = fakeCache();
    const deps = {
      fetch: async () => new Response('no', { status: 404 }),
      open: async () => cache,
    };
    expect((await respond(asset(), 'cache-first', false, deps)).status).toBe(404);
    expect((await respond(new Request(`${origin}/x`), 'network-first', false, deps)).status).toBe(
      404,
    );
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('network-first: stores navigations as the shell and falls back to it offline', async () => {
    const cache = fakeCache();
    const online = { fetch: async () => new Response('<html>v2'), open: async () => cache };
    await respond(new Request(`${origin}/`), 'network-first', true, online);
    expect(cache.data.has(SHELL_URL)).toBe(true);

    const offline = {
      fetch: async () => {
        throw new TypeError('offline');
      },
      open: async () => cache,
    };
    const res = await respond(new Request(`${origin}/deep/link`), 'network-first', true, offline);
    expect(await res.text()).toBe('<html>v2');
    await expect(
      respond(new Request(`${origin}/icon.svg`), 'network-first', false, offline),
    ).rejects.toThrow('offline');
  });
});
