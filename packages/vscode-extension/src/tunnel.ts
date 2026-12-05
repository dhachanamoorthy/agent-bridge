import { delimiter as posixDelimiter } from 'node:path/posix';
import { delimiter as winDelimiter } from 'node:path/win32';
import type { Logger } from '@agent-bridge/server';

/**
 * Opt-in public access (ADR 0011): the server stays on loopback and a supervised child process,
 * `cloudflared` or `ssh -R`, carries traffic to it from a public https URL.
 */

export interface SshTunnelSettings {
  kind: 'ssh';
  /** `user@host` (or a `~/.ssh/config` alias). */
  destination: string;
  /** Port on the server's loopback that its reverse proxy (e.g. Caddy) forwards to. */
  remotePort: number;
  /** The https URL the server's reverse proxy answers on. */
  publicUrl: string;
  identityFile?: string;
  /** Extra ssh options, placed before the destination. */
  sshArgs: string[];
}

interface CloudflareQuickSettings {
  kind: 'cloudflare-quick';
  /** Explicit `cloudflared` executable; else PATH and the usual install locations. */
  cloudflaredPath?: string;
}

export type TunnelSettings = CloudflareQuickSettings | SshTunnelSettings;

/** A process to run and how to learn its public URL. */
export interface TunnelCommand {
  kind: TunnelSettings['kind'];
  command: string;
  args: string[];
  /** Known up front (ssh); otherwise parsed from the process output (quick tunnel). */
  fixedUrl?: string;
}

export function cloudflaredArgs(port: number): string[] {
  return ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
}

/**
 * `-N`: forward only, no remote command. `BatchMode`: never wait on a password or host-key prompt.
 * `ExitOnForwardFailure`: exit (and so be restarted) when the remote port is taken. `-v` prints
 * "remote forward success", the only sign the forward is up.
 */
export function sshArgs(cfg: SshTunnelSettings, port: number): string[] {
  return [
    '-N',
    '-T',
    '-v',
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    '-R',
    `127.0.0.1:${cfg.remotePort}:127.0.0.1:${port}`,
    ...(cfg.identityFile ? ['-i', cfg.identityFile, '-o', 'IdentitiesOnly=yes'] : []),
    ...cfg.sshArgs,
    '--',
    cfg.destination,
  ];
}

export function tunnelCommand(cfg: TunnelSettings, port: number, binary: string): TunnelCommand {
  return cfg.kind === 'ssh'
    ? { kind: 'ssh', command: binary, args: sshArgs(cfg, port), fixedUrl: cfg.publicUrl }
    : { kind: 'cloudflare-quick', command: binary, args: cloudflaredArgs(port) };
}

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const SSH_READY = /remote forward success/i;

/** The quick-tunnel URL in a line of `cloudflared` output, if any. */
export function parseQuickTunnelUrl(line: string): string | undefined {
  const match = QUICK_URL.exec(line)?.[0];
  // `api.trycloudflare.com` is the service cloudflared asks for a tunnel, not the tunnel itself.
  return match && !/^https:\/\/api\./i.test(match) ? match.toLowerCase() : undefined;
}

export interface FindBinaryInput {
  name: 'cloudflared' | 'ssh';
  configured?: string | undefined;
  path: string | undefined;
  platform: NodeJS.Platform;
  isExecutable(file: string): boolean;
}

export type FindBinaryResult = { ok: true; path: string } | { ok: false; message: string };

/** Locate `cloudflared`/`ssh`: the configured path only, else PATH, then common install folders. */
export function findTunnelBinary(input: FindBinaryInput): FindBinaryResult {
  const { name, configured, platform, isExecutable } = input;
  if (configured) {
    return isExecutable(configured)
      ? { ok: true, path: configured }
      : { ok: false, message: `${configured} is not an executable file.` };
  }
  const win = platform === 'win32';
  const sep = win ? '\\' : '/';
  const file = win ? `${name}.exe` : name;
  const dirs = (input.path ?? '').split(win ? winDelimiter : posixDelimiter).filter(Boolean);
  const known = win
    ? ['C:\\Windows\\System32\\OpenSSH', 'C:\\Program Files (x86)\\cloudflared']
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const candidates = [...new Set([...dirs, ...known])].map((d) =>
    d.endsWith(sep) ? `${d}${file}` : `${d}${sep}${file}`,
  );
  const found = candidates.find((c) => isExecutable(c));
  if (found) return { ok: true, path: found };
  return {
    ok: false,
    message:
      name === 'cloudflared'
        ? '`cloudflared` not found. Install it (macOS: `brew install cloudflared`) or set agentBridge.cloudflaredPath.'
        : '`ssh` not found. Install an OpenSSH client.',
  };
}

/** The part of a child process the supervisor uses (`child_process.spawn` with piped output). */
export interface TunnelChild {
  stdout: { on(event: 'data', cb: (chunk: Buffer | string) => void): unknown } | null;
  stderr: { on(event: 'data', cb: (chunk: Buffer | string) => void): unknown } | null;
  once(event: 'exit', cb: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: 'error', cb: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface TunnelOptions {
  spawn(command: string, args: readonly string[]): TunnelChild;
  log: Logger;
  /** The public URL changed after a restart (a new quick tunnel). Not called for the first URL. */
  onUrl?(url: string): void;
  /** How long the first start may take. Default 30 s. */
  readyTimeoutMs?: number;
  /** Restart delays after the tunnel was up: doubles from `minMs` to `maxMs`. */
  backoff?: { minMs: number; maxMs: number };
  /** Wait for a graceful exit before SIGKILL. Default 3 s. */
  killTimeoutMs?: number;
}

export interface Tunnel {
  /** Resolves with the first public URL; rejects when the first start fails. */
  readonly url: Promise<string>;
  dispose(): Promise<void>;
}

const TAIL_LINES = 5;

/**
 * Run and supervise a tunnel process. A first start that fails rejects `url` (with the end of the
 * process output, which says why). Once it has been up, an exit restarts it with backoff.
 */
export function startTunnel(cmd: TunnelCommand, opts: TunnelOptions): Tunnel {
  const { log } = opts;
  const backoff = opts.backoff ?? { minMs: 1_000, maxMs: 60_000 };
  let child: TunnelChild | undefined;
  let exited: Promise<void> = Promise.resolve();
  let current: string | undefined;
  let disposed = false;
  let delay = backoff.minMs;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveFirst: (url: string) => void = () => {};
  let rejectFirst: (e: Error) => void = () => {};
  const url = new Promise<string>((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  // Avoid an unhandled rejection when the caller has already given up on the first URL.
  url.catch(() => undefined);

  const readyTimer = setTimeout(() => {
    if (current !== undefined) return;
    rejectFirst(new Error(`the ${cmd.kind} tunnel did not come up in time`));
    void dispose();
  }, opts.readyTimeoutMs ?? 30_000);

  function ready(next: string): void {
    delay = backoff.minMs;
    if (next === current) return;
    const first = current === undefined;
    current = next;
    log.info('tunnel up', { kind: cmd.kind, url: next });
    if (first) {
      clearTimeout(readyTimer);
      resolveFirst(next);
    } else {
      opts.onUrl?.(next);
    }
  }

  function run(): void {
    const tail: string[] = [];
    let up = false;
    const proc = opts.spawn(cmd.command, cmd.args);
    child = proc;
    const onData = (chunk: Buffer | string): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim() === '') continue;
        tail.push(line.trim());
        if (tail.length > TAIL_LINES) tail.shift();
        log.debug('tunnel output', { line });
        const found =
          cmd.fixedUrl === undefined
            ? parseQuickTunnelUrl(line)
            : SSH_READY.test(line)
              ? cmd.fixedUrl
              : undefined;
        if (found) {
          up = true;
          ready(found);
        }
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    exited = new Promise<void>((resolve) => {
      let done = false;
      const finish = (why: string): void => {
        if (done) return;
        done = true;
        if (child === proc) child = undefined;
        resolve();
        if (disposed) return;
        const detail = tail.join(' | ');
        if (current === undefined) {
          clearTimeout(readyTimer);
          rejectFirst(new Error(`the ${cmd.kind} tunnel ${why}${detail ? `: ${detail}` : ''}`));
          disposed = true;
          return;
        }
        log.warn('tunnel stopped; restarting', { kind: cmd.kind, why, delayMs: delay, detail });
        restartTimer = setTimeout(run, delay);
        delay = up ? backoff.minMs : Math.min(delay * 2, backoff.maxMs);
      };
      proc.once('exit', (code, signal) => finish(`exited (${signal ?? `code ${code}`})`));
      proc.once('error', (e) => finish(`could not start (${e.message})`));
    });
  }

  async function dispose(): Promise<void> {
    disposed = true;
    clearTimeout(readyTimer);
    if (restartTimer) clearTimeout(restartTimer);
    const proc = child;
    if (!proc) return;
    proc.kill('SIGTERM');
    const killTimer = setTimeout(() => proc.kill('SIGKILL'), opts.killTimeoutMs ?? 3_000);
    await exited;
    clearTimeout(killTimer);
  }

  run();
  return { url, dispose };
}
