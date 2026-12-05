import { EventEmitter } from 'node:events';
import { createLogger, type LogRecord } from '@agent-bridge/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloudflaredArgs,
  findTunnelBinary,
  parseQuickTunnelUrl,
  type SshTunnelSettings,
  sshArgs,
  startTunnel,
  type TunnelChild,
  type TunnelCommand,
  tunnelCommand,
} from './tunnel.js';

const ssh: SshTunnelSettings = {
  kind: 'ssh',
  destination: 'me@vps',
  remotePort: 9000,
  publicUrl: 'https://bridge.example.com',
  sshArgs: ['-p', '2222'],
};

describe('commands', () => {
  it('points cloudflared at loopback', () => {
    expect(cloudflaredArgs(7420)).toEqual([
      'tunnel',
      '--no-autoupdate',
      '--url',
      'http://127.0.0.1:7420',
    ]);
  });

  it('builds a forward-only, non-interactive ssh reverse tunnel', () => {
    const args = sshArgs({ ...ssh, identityFile: '/k' }, 7420);
    expect(args).toEqual(
      expect.arrayContaining(['-N', 'BatchMode=yes', 'ExitOnForwardFailure=yes']),
    );
    expect(args.slice(args.indexOf('-R'), args.indexOf('-R') + 2)).toEqual([
      '-R',
      '127.0.0.1:9000:127.0.0.1:7420',
    ]);
    // The destination comes last, after `--`, so it can never be read as an option.
    expect(args.slice(-8)).toEqual([
      '-i',
      '/k',
      '-o',
      'IdentitiesOnly=yes',
      '-p',
      '2222',
      '--',
      'me@vps',
    ]);
  });

  it('knows the ssh URL up front, not the quick tunnel one', () => {
    expect(tunnelCommand(ssh, 1, '/usr/bin/ssh')).toMatchObject({
      command: '/usr/bin/ssh',
      fixedUrl: 'https://bridge.example.com',
    });
    expect(tunnelCommand({ kind: 'cloudflare-quick' }, 1, 'cf').fixedUrl).toBeUndefined();
  });

  it.each([
    [
      '2026 INF |  https://Calm-Words-Here.trycloudflare.com   |',
      'https://calm-words-here.trycloudflare.com',
    ],
    ['INF Requesting new quick Tunnel on https://api.trycloudflare.com...', undefined],
    ['INF Starting tunnel', undefined],
    ['https://evil.example/?x=.trycloudflare.com', undefined],
  ])('parses %j', (line, url) => {
    expect(parseQuickTunnelUrl(line)).toBe(url);
  });
});

describe('findTunnelBinary', () => {
  const find = (has: string[], over: Partial<Parameters<typeof findTunnelBinary>[0]> = {}) =>
    findTunnelBinary({
      name: 'cloudflared',
      path: '/a:/b/',
      platform: 'darwin',
      isExecutable: (f) => has.includes(f),
      ...over,
    });

  it('searches PATH, then the usual folders', () => {
    expect(find(['/b/cloudflared', '/opt/homebrew/bin/cloudflared'])).toEqual({
      ok: true,
      path: '/b/cloudflared',
    });
    expect(find(['/opt/homebrew/bin/cloudflared'], { path: undefined })).toEqual({
      ok: true,
      path: '/opt/homebrew/bin/cloudflared',
    });
  });

  it('uses only the configured path when set', () => {
    expect(find(['/b/cloudflared'], { configured: '/x/cf' })).toMatchObject({ ok: false });
    expect(find(['/x/cf'], { configured: '/x/cf' })).toEqual({ ok: true, path: '/x/cf' });
  });

  it('finds .exe files on Windows and explains a missing binary', () => {
    expect(
      find(['C:\\Windows\\System32\\OpenSSH\\ssh.exe'], {
        name: 'ssh',
        platform: 'win32',
        path: 'C:\\bin',
      }),
    ).toEqual({ ok: true, path: 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' });
    expect(find([])).toMatchObject({ ok: false, message: expect.stringMatching(/brew install/) });
    expect(find([], { name: 'ssh' })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/OpenSSH/),
    });
  });
});

class FakeChild extends EventEmitter implements TunnelChild {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  signals: string[] = [];
  /** Exit on SIGTERM (true) or only on SIGKILL. */
  constructor(private readonly graceful = true) {
    super();
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal ?? 'SIGTERM');
    if (this.graceful || signal === 'SIGKILL')
      queueMicrotask(() => this.exit(null, signal ?? null));
    return true;
  }
  say(line: string): void {
    this.stderr.emit('data', Buffer.from(`${line}\n`));
  }
  exit(code: number | null, signal: string | null = null): void {
    this.emit('exit', code, signal);
  }
}

describe('startTunnel', () => {
  let records: LogRecord[];
  let children: FakeChild[];
  let graceful: boolean;
  const quick: TunnelCommand = { kind: 'cloudflare-quick', command: 'cf', args: [] };
  const sshCmd: TunnelCommand = { kind: 'ssh', command: 'ssh', args: [], fixedUrl: ssh.publicUrl };

  beforeEach(() => {
    vi.useFakeTimers();
    records = [];
    children = [];
    graceful = true;
  });
  afterEach(() => vi.useRealTimers());

  const start = (cmd: TunnelCommand, onUrl?: (url: string) => void) =>
    startTunnel(cmd, {
      spawn: () => {
        const c = new FakeChild(graceful);
        children.push(c);
        return c;
      },
      log: createLogger({ level: 'debug', sink: (r) => records.push(r) }),
      ...(onUrl ? { onUrl } : {}),
      backoff: { minMs: 100, maxMs: 400 },
    });
  const child = (i: number): FakeChild => {
    const c = children[i];
    if (!c) throw new Error(`no child ${i}`);
    return c;
  };

  it('resolves with the quick tunnel URL from the output', async () => {
    const t = start(quick);
    child(0).say('INF Requesting new quick Tunnel on https://api.trycloudflare.com');
    child(0).say('INF |  https://a-b-c.trycloudflare.com  |');
    await expect(t.url).resolves.toBe('https://a-b-c.trycloudflare.com');
    await t.dispose();
    expect(child(0).signals).toEqual(['SIGTERM']);
  });

  it('treats ssh as up once the remote forward succeeds', async () => {
    const t = start(sshCmd);
    child(0).say('debug1: Authenticated to vps');
    child(0).say('debug1: remote forward success for: listen 127.0.0.1:9000, connect 127.0.0.1:1');
    await expect(t.url).resolves.toBe('https://bridge.example.com');
    await t.dispose();
  });

  it('fails the first start with the end of the output', async () => {
    const t = start(sshCmd);
    child(0).say('Host key verification failed.');
    child(0).exit(255);
    await expect(t.url).rejects.toThrow(/exited \(code 255\): Host key verification failed\./);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(children).toHaveLength(1);
  });

  it('fails when the binary cannot be spawned', async () => {
    const t = start(quick);
    child(0).emit('error', new Error('spawn ENOENT'));
    await expect(t.url).rejects.toThrow(/could not start \(spawn ENOENT\)/);
  });

  it('gives up when the first start takes too long', async () => {
    const t = start(quick);
    const failed = expect(t.url).rejects.toThrow(/did not come up in time/);
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(child(0).signals).toEqual(['SIGTERM']);
  });

  it('restarts with backoff and reports a new URL', async () => {
    const urls: string[] = [];
    const t = start(quick, (u) => urls.push(u));
    child(0).say('https://one.trycloudflare.com');
    await t.url;

    child(0).exit(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);

    child(1).exit(1); // never came up: the next delay doubles
    await vi.advanceTimersByTimeAsync(100);
    expect(children).toHaveLength(3);
    child(2).exit(1);
    await vi.advanceTimersByTimeAsync(199);
    expect(children).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(4);

    child(3).say('https://two.trycloudflare.com');
    child(3).say('https://two.trycloudflare.com');
    expect(urls).toEqual(['https://two.trycloudflare.com']);
    expect(records.some((r) => r.msg === 'tunnel stopped; restarting')).toBe(true);
    await t.dispose();
  });

  it('does not restart after dispose, and SIGKILLs a stuck process', async () => {
    graceful = false;
    const t = start(quick);
    child(0).say('https://one.trycloudflare.com');
    await t.url;
    const done = t.dispose();
    await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(child(0).signals).toEqual(['SIGTERM', 'SIGKILL']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(children).toHaveLength(1);
  });

  it('cancels a pending restart on dispose', async () => {
    const t = start(quick);
    child(0).say('https://one.trycloudflare.com');
    await t.url;
    child(0).exit(1);
    await t.dispose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(children).toHaveLength(1);
  });
});
