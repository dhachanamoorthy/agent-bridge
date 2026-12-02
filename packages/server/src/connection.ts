import type { ContextService } from '@agent-bridge/context';
import {
  type Command,
  type CommandResult,
  type CommandType,
  checkCompatibility,
  type ErrorCode,
  PROTOCOL_VERSION,
  type ProtocolEvent,
  parseCommand,
  type Response,
} from '@agent-bridge/protocol';
import type { DeviceInfo, DeviceRegistry } from './auth.js';
import { ServerError } from './errors.js';
import type { Logger } from './logger.js';
import type { FailureRateLimiter } from './rate-limit.js';
import type { SessionManager } from './sessions.js';

/** WebSocket close codes (4000–4999 are application-defined). */
export const CloseCode = {
  incompatible: 4400,
  unauthorized: 4401,
  rateLimited: 4429,
} as const;

export interface ConnectionDeps {
  devices: DeviceRegistry;
  limiter: FailureRateLimiter;
  sessions: SessionManager;
  context: ContextService;
  log: Logger;
  /** Rate-limit key, normally the remote address. */
  remote: string;
  send(message: Response | ProtocolEvent): void;
  close(code: number, reason: string): void;
}

const DEFAULT_SEARCH_LIMIT = 50;

/**
 * One client connection's command handling, independent of the socket. Nothing but `hello` is accepted
 * until the device token checks out (hard rule 6).
 */
export class Connection {
  readonly #deps: ConnectionDeps;
  readonly #subscriptions = new Map<string, () => void>();
  #device: DeviceInfo | undefined;
  #closed = false;

  constructor(deps: ConnectionDeps) {
    this.#deps = deps;
  }

  get device(): DeviceInfo | undefined {
    return this.#device;
  }

  /** Handle one text frame. Never throws. */
  async handle(text: string): Promise<void> {
    if (this.#closed) return;
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      this.#deps.log.debug('ignored non-JSON frame');
      return;
    }
    const parsed = parseCommand(input);
    const id = idOf(input);
    if (parsed.kind === 'invalid') {
      if (id) this.#fail(id, 'bad_request', parsed.error);
      return;
    }
    if (parsed.kind === 'unknown') {
      if (id) this.#fail(id, 'unsupported', `unknown command: ${parsed.type}`);
      return;
    }
    const cmd = parsed.value;
    if (cmd.type === 'hello') {
      this.#hello(cmd);
      return;
    }
    if (!this.#device) {
      this.#fail(cmd.id, 'unauthorized', 'send hello with a device token first');
      this.close(CloseCode.unauthorized, 'unauthorized');
      return;
    }
    try {
      await this.#dispatch(cmd);
    } catch (e) {
      if (e instanceof ServerError) this.#fail(cmd.id, e.code, e.message);
      else {
        this.#deps.log.error('command failed', { type: cmd.type, error: e });
        this.#fail(cmd.id, 'internal', 'internal error');
      }
    }
  }

  close(code: number, reason: string): void {
    if (this.#closed) return;
    this.dispose();
    this.#deps.close(code, reason);
  }

  /** Drop subscriptions; the socket is already gone or closing. */
  dispose(): void {
    this.#closed = true;
    for (const unsubscribe of this.#subscriptions.values()) unsubscribe();
    this.#subscriptions.clear();
  }

  #hello(cmd: Extract<Command, { type: 'hello' }>): void {
    const { limiter, devices, remote, log } = this.#deps;
    if (this.#device) {
      this.#fail(cmd.id, 'bad_request', 'already authenticated');
      return;
    }
    if (limiter.isBlocked(remote)) {
      this.#fail(cmd.id, 'rate_limited', 'too many failed attempts; try again later');
      this.close(CloseCode.rateLimited, 'rate limited');
      return;
    }
    const compat = checkCompatibility(PROTOCOL_VERSION, cmd.data.protocolVersion);
    if (!compat.ok) {
      this.#fail(cmd.id, 'incompatible_version', compat.reason);
      this.close(CloseCode.incompatible, 'incompatible protocol');
      return;
    }
    const device = cmd.data.token ? devices.verify(cmd.data.token) : undefined;
    if (!device) {
      limiter.fail(remote);
      log.warn('authentication failed', { remote });
      this.#fail(cmd.id, 'unauthorized', 'invalid or revoked device token');
      this.close(CloseCode.unauthorized, 'unauthorized');
      return;
    }
    limiter.succeed(remote);
    this.#device = device;
    log.info('device connected', { deviceId: device.id, client: cmd.data.client });
    this.#ok(cmd.id, { protocolVersion: PROTOCOL_VERSION });
  }

  async #dispatch(cmd: Exclude<Command, { type: 'hello' }>): Promise<void> {
    const { sessions, context } = this.#deps;
    switch (cmd.type) {
      case 'agents.list':
        this.#ok(cmd.id, { agents: await sessions.listAgents() });
        return;
      case 'session.create': {
        const sessionId = await sessions.create(cmd.data);
        this.#ok(cmd.id, { sessionId });
        this.#subscribe(sessionId, 0);
        return;
      }
      case 'prompt.send':
        await sessions.send(cmd.data.sessionId, cmd.data.text, cmd.data.context);
        this.#ok(cmd.id, {});
        return;
      case 'interrupt':
        await sessions.interrupt(cmd.data.sessionId);
        this.#ok(cmd.id, {});
        return;
      case 'permission.respond':
        await sessions.respond(cmd.data.sessionId, cmd.data.requestId, cmd.data.optionId);
        this.#ok(cmd.id, {});
        return;
      case 'files.search': {
        const paths = await context.search(cmd.data.query, cmd.data.limit ?? DEFAULT_SEARCH_LIMIT);
        this.#ok(cmd.id, { files: paths.map((path) => ({ path })) });
        return;
      }
      case 'ping':
        this.#ok(cmd.id, {});
        return;
      case 'sync': {
        // Replay, then the response, then live events: all synchronous, so nothing interleaves.
        const lastSeq = this.#subscribe(cmd.data.sessionId, cmd.data.afterSeq);
        this.#ok(cmd.id, { lastSeq });
        return;
      }
    }
  }

  /** (Re)subscribe to a session, sending the replay first. Returns the last seq. */
  #subscribe(sessionId: string, afterSeq: number): number {
    this.#subscriptions.get(sessionId)?.();
    const sub = this.#deps.sessions.subscribe(sessionId, afterSeq, (e) => this.#deps.send(e));
    this.#subscriptions.set(sessionId, sub.unsubscribe);
    for (const event of sub.replay) this.#deps.send(event);
    return sub.lastSeq;
  }

  #ok(id: string, result: CommandResult<CommandType>): void {
    this.#deps.send({ type: 'response', id, ok: true, result });
  }

  #fail(id: string, code: ErrorCode, message: string): void {
    this.#deps.send({ type: 'response', id, ok: false, error: { code, message } });
  }
}

function idOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('id' in input)) return undefined;
  const id = input.id;
  return typeof id === 'string' && id.length > 0 && id.length <= 256 ? id : undefined;
}
