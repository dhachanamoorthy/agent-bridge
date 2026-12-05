import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockAdapter } from '@agent-bridge/adapter-mock';
import { createFsContextService } from '@agent-bridge/context';
import {
  createLogger,
  type LogRecord,
  type RunningServer,
  type ServerOptions,
  startServer,
} from '@agent-bridge/server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEntry } from './agents.js';
import { Bridge, type BridgeDeps, BridgeError, type BridgeState } from './bridge.js';
import { DEVICES_KEY, type SecretStore } from './device-store.js';
import { readSettings, type Settings } from './settings.js';

let dir: string;
const bridges: Bridge[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ab-bridge-'));
});
afterEach(async () => {
  await Promise.all(bridges.splice(0).map((b) => b.dispose()));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

function secrets(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key),
    store: async (key, value) => {
      data.set(key, value);
    },
  };
}

const mockEntry: AgentEntry = { id: 'mock', label: 'Mock', module: 'unused' };

type Over = Omit<Partial<BridgeDeps>, 'settings' | 'secrets'> & {
  settings?: Partial<Settings>;
  secrets?: ReturnType<typeof secrets>;
};

function setup(over: Over = {}) {
  const records: LogRecord[] = [];
  const settings: Settings = {
    ...readSettings(() => undefined),
    port: 0,
    bindAddress: 'loopback',
    ...over.settings,
  };
  const states: BridgeState[] = [];
  const store = over.secrets ?? secrets();
  const bridge = new Bridge({
    workspace: () => ({ trusted: true, roots: [{ name: 'ws', path: dir }] }),
    secrets: store,
    agents: () => [mockEntry],
    loadAgent: async () => createMockAdapter({ timeScale: 0 }),
    createContext: async (roots) => createFsContextService({ roots }),
    interfaces: () => ({}),
    staticDir: dir,
    log: createLogger({ level: 'debug', sink: (r) => records.push(r) }),
    ...over,
    settings: () => settings,
  });
  bridge.onDidChange((s) => states.push(s));
  bridges.push(bridge);
  return { bridge, records, states, store };
}

function running(b: Bridge) {
  const s = b.state;
  if (s.status !== 'running') throw new Error(`not running: ${s.status}`);
  return s;
}

async function pair(b: Bridge, name = 'Phone'): Promise<string> {
  const { code } = b.createPairing();
  const res = await fetch(`${running(b).serverUrl}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, deviceName: name }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

describe('Bridge refusals', () => {
  it.each<[string, Over, RegExp]>([
    [
      'an untrusted workspace',
      { workspace: () => ({ trusted: false, roots: [{ name: 'ws', path: '/x' }] }) },
      /untrusted/,
    ],
    ['no folder', { workspace: () => ({ trusted: true, roots: [] }) }, /Open a folder/],
    ['no enabled agent', { agents: () => [] }, /allowedAgents/],
    [
      'no loadable agent',
      { loadAgent: () => Promise.reject(new Error('boom')) },
      /No agent could be loaded/,
    ],
    ['a missing interface', { settings: { bindAddress: 'tailscale' } }, /Tailscale/],
  ])('refuses %s', async (_name, over, message) => {
    const { bridge, states } = setup(over);
    await expect(bridge.start()).rejects.toThrow(BridgeError);
    expect(bridge.state).toMatchObject({
      status: 'error',
      message: expect.stringMatching(message),
    });
    expect(states.map((s) => s.status)).toEqual(['starting', 'error']);
  });

  it('needs a running server for pairing and revocation', () => {
    const { bridge } = setup();
    expect(() => bridge.createPairing()).toThrow(/not running/);
    expect(() => bridge.revokeAll()).toThrow(/not running/);
  });
});

describe('Bridge lifecycle', () => {
  it('starts, pairs a device, persists it in secrets and stops', async () => {
    const logDir = join(dir, 'logs', 'nested');
    const { bridge, states, store } = setup({ logDir });
    await bridge.start();
    await bridge.start(); // no-op
    const state = running(bridge);
    expect(state).toMatchObject({
      phoneUrl: state.serverUrl,
      bindKind: 'loopback',
      localOnly: true,
      agents: [{ id: 'mock', displayName: 'Mock agent' }],
      devices: [],
    });
    const pairing = bridge.createPairing();
    expect(pairing.link).toBe(`${state.serverUrl}/#pair=${pairing.code}`);

    await pair(bridge, 'Pixel');
    expect(running(bridge).devices).toEqual([expect.objectContaining({ name: 'Pixel' })]);
    await bridge.stop();
    expect(bridge.state).toEqual({ status: 'stopped' });
    expect(states.map((s) => s.status)).toEqual(['starting', 'running', 'running', 'stopped']);
    const saved = JSON.parse(store.data.get(DEVICES_KEY) ?? '[]') as {
      name: string;
      tokenHash: string;
    }[];
    expect(saved).toEqual([
      expect.objectContaining({ name: 'Pixel', tokenHash: expect.any(String) }),
    ]);
    expect(JSON.stringify(saved)).not.toContain('ab1_');
    expect(await readdir(logDir)).toEqual([]);
    await bridge.stop(); // idempotent
  });

  it('restores devices on the next start and revokes them', async () => {
    const store = secrets();
    const first = setup({ secrets: store }).bridge;
    await first.start();
    await pair(first, 'A');
    await pair(first, 'B');
    await first.stop();

    const second = setup({ secrets: store }).bridge;
    await second.start();
    const [a, b] = running(second).devices;
    expect([a?.name, b?.name]).toEqual(['A', 'B']);
    expect(second.revoke(a?.id ?? '')).toBe(true);
    expect(second.revoke('nope')).toBe(false);
    expect(running(second).devices.map((d) => d.name)).toEqual(['B']);
    second.revokeAll();
    expect(running(second).devices).toEqual([]);
    await second.stop();
    expect(store.data.get(DEVICES_KEY)).toBe('[]');
  });

  it('starts with the agents that load and logs the others', async () => {
    const { bridge, records } = setup({
      agents: () => [mockEntry, { id: 'broken', label: 'Broken', module: 'x' }],
      loadAgent: async (e) => {
        if (e.id === 'broken') throw new Error('missing CLI');
        return createMockAdapter({ timeScale: 0 });
      },
    });
    await bridge.start();
    expect(running(bridge).agents.map((a) => a.id)).toEqual(['mock']);
    expect(records).toContainEqual(expect.objectContaining({ msg: 'agent failed to load' }));
  });

  it('uses pairingUrl for links and lets the server answer to its host name', async () => {
    let seen: ServerOptions | undefined;
    const { bridge } = setup({
      settings: { pairingUrl: 'https://box.tailnet.ts.net', hostnames: ['box'] },
      startServer: (opts) => {
        seen = opts;
        return startServer(opts);
      },
    });
    await bridge.start();
    expect(seen?.hostnames).toEqual(['box', 'box.tailnet.ts.net']);
    expect(running(bridge)).toMatchObject({
      phoneUrl: 'https://box.tailnet.ts.net',
      localOnly: false,
    });
    expect(bridge.createPairing().link).toMatch(/^https:\/\/box\.tailnet\.ts\.net\/#pair=/);
  });

  it('explains a busy port', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = (blocker.address() as { port: number }).port;
    try {
      const { bridge } = setup({ settings: { port } });
      await expect(bridge.start()).rejects.toThrow(`Port ${port} is in use`);
    } finally {
      blocker.close();
    }
  });

  it.each([
    [Object.assign(new Error('x'), { code: 'EADDRNOTAVAIL' }), /no such address/],
    [new Error('refusing to bind 8.8.8.8'), /could not start: refusing/],
  ])('reports other listen failures: %s', async (error, message) => {
    const { bridge } = setup({ startServer: () => Promise.reject(error) });
    await expect(bridge.start()).rejects.toThrow(message);
  });

  it('serializes start and stop', async () => {
    const { bridge, states } = setup();
    await Promise.all([bridge.start(), bridge.stop(), bridge.start()]);
    expect(states.map((s) => s.status)).toEqual([
      'starting',
      'running',
      'stopped',
      'starting',
      'running',
    ]);
  });
});

describe('Bridge tunnels (ADR 0011)', () => {
  const quick = { kind: 'cloudflare-quick' } as const;

  function fakeTunnel(url: Promise<string>) {
    const calls: { port: number; onUrl(url: string): void }[] = [];
    let disposed = 0;
    const startTunnel: BridgeDeps['startTunnel'] = (_cfg, port, hooks) => {
      calls.push({ port, onUrl: hooks.onUrl });
      return {
        url,
        dispose: async () => {
          disposed += 1;
        },
      };
    };
    return { startTunnel, calls, disposed: () => disposed };
  }

  it('binds loopback, trusts the proxy and links to the tunnel URL', async () => {
    let seen: ServerOptions | undefined;
    const fake = fakeTunnel(Promise.resolve('https://a-b.trycloudflare.com'));
    const { bridge } = setup({
      settings: { bindAddress: 'auto', tunnel: quick, pairingUrl: 'https://ignored.example' },
      interfaces: () => ({ utun4: [{ address: '100.64.0.9', family: 'IPv4', internal: false }] }),
      startTunnel: fake.startTunnel,
      startServer: (opts) => {
        seen = opts;
        return startServer(opts);
      },
    });
    await bridge.start();
    expect(seen).toMatchObject({ host: '127.0.0.1', trustProxy: true, hostnames: [] });
    const state = running(bridge);
    expect(state).toMatchObject({
      phoneUrl: 'https://a-b.trycloudflare.com',
      tunnel: 'cloudflare-quick',
      localOnly: false,
    });
    expect(fake.calls[0]?.port).toBe(Number(new URL(state.serverUrl).port));
    expect(bridge.createPairing().link).toMatch(/^https:\/\/a-b\.trycloudflare\.com\/#pair=/);
    const status = (host: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const url = new URL(state.serverUrl);
        request({ host: url.hostname, port: url.port, path: '/', headers: { Host: host } }, (r) => {
          r.resume();
          resolve(r.statusCode);
        })
          .on('error', reject)
          .end();
      });
    expect(await status('a-b.trycloudflare.com')).not.toBe(421);
    expect(await status('other.trycloudflare.com')).toBe(421);

    await bridge.stop();
    expect(fake.disposed()).toBe(1);
  });

  it('follows a new URL after a tunnel restart', async () => {
    const fake = fakeTunnel(Promise.resolve('https://one.trycloudflare.com'));
    const { bridge, records } = setup({
      settings: { tunnel: quick },
      startTunnel: fake.startTunnel,
    });
    await bridge.start();
    fake.calls[0]?.onUrl('https://two.trycloudflare.com');
    expect(running(bridge).phoneUrl).toBe('https://two.trycloudflare.com');
    expect(records.some((r) => /must pair again/.test(r.msg))).toBe(true);
  });

  it.each<[string, Over, RegExp]>([
    [
      'an invalid ssh tunnel',
      { settings: { tunnel: { kind: 'invalid', message: 'agentBridge.sshTunnel: nope' } } },
      /sshTunnel: nope/,
    ],
    ['a host without tunnel support', { settings: { tunnel: quick } }, /not available/],
    [
      'a non-loopback bind',
      {
        settings: { tunnel: quick, bindAddress: '100.64.0.9' },
        startTunnel: fakeTunnel(Promise.resolve('https://x.trycloudflare.com')).startTunnel,
      },
      /needs a loopback bind/,
    ],
    [
      'a missing binary',
      {
        settings: { tunnel: quick },
        startTunnel: () => {
          throw new BridgeError('`cloudflared` not found.');
        },
      },
      /Could not open the tunnel: `cloudflared` not found/,
    ],
  ])('refuses %s', async (_name, over, message) => {
    const { bridge } = setup(over);
    await expect(bridge.start()).rejects.toThrow(message);
    expect(bridge.state.status).toBe('error');
  });

  it('closes the server when the tunnel never comes up', async () => {
    const fake = fakeTunnel(Promise.reject(new Error('the ssh tunnel exited (code 255)')));
    let server: RunningServer | undefined;
    const { bridge } = setup({
      settings: { tunnel: quick },
      startTunnel: fake.startTunnel,
      startServer: async (opts) => {
        server = await startServer(opts);
        return server;
      },
    });
    await expect(bridge.start()).rejects.toThrow(
      /Could not open the tunnel: the ssh tunnel exited/,
    );
    expect(fake.disposed()).toBe(1);
    await expect(fetch(`${server?.url}/`)).rejects.toThrow();
  });
});
