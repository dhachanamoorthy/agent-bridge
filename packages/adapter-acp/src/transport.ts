import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { type AgentApp, ndJsonStream, type Stream } from '@agentclientprotocol/sdk';

/** A connection to one ACP agent: a JSON-RPC stream (or an in-process agent, in tests). */
export interface AcpTransport {
  target: Stream | AgentApp;
  /** Resolves when the agent is gone, with a reason when it exited on its own. */
  exited: Promise<string | undefined>;
  /** Stop the agent. Idempotent. */
  close(): void;
}

/** Opens a transport for a session in `cwd`. Injectable for fixture tests. */
export type Connector = (cwd: string) => AcpTransport;

export interface SpawnOptions {
  command: string;
  args: readonly string[];
  /** Added to the inherited environment. */
  env?: Readonly<Record<string, string>>;
}

/**
 * The agent's environment: the worker's (the user's own, when the host passes it through) plus the
 * configured extras, minus `ELECTRON_RUN_AS_NODE`, which only the worker needs inside VS Code.
 */
export function agentEnv(
  base: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _electron, ...rest } = base;
  return { ...rest, ...extra };
}

/** Last bytes of stderr kept to explain an unexpected exit. */
const STDERR_TAIL = 2000;

/** How long a closed agent gets to exit after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 3000;

/**
 * Spawns the agent as a child process speaking newline-delimited JSON-RPC on stdio. No shell: the
 * command and args are passed as given (so a Windows `.cmd` shim must be named with its interpreter).
 */
export function spawnConnector(opts: SpawnOptions): Connector {
  return (cwd) => {
    const child = spawn(opts.command, [...opts.args], {
      cwd,
      env: agentEnv(process.env, opts.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });
    let closing = false;
    const exited = new Promise<string | undefined>((resolve) => {
      child.once('error', (err) => resolve(`could not start ${opts.command}: ${err.message}`));
      child.once('exit', (code, signal) => {
        if (closing) return resolve(undefined);
        const how = signal ? `signal ${signal}` : `code ${String(code)}`;
        const tail = stderr.trim();
        resolve(`${opts.command} exited (${how})${tail ? `: ${tail}` : ''}`);
      });
    });
    // Writes after the agent exits must not crash the worker; the exit is reported via `exited`.
    child.stdin.on('error', () => {});
    const target = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    return {
      target,
      exited,
      close() {
        if (closing) return;
        closing = true;
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
        timer.unref();
        child.once('exit', () => clearTimeout(timer));
      },
    };
  };
}
