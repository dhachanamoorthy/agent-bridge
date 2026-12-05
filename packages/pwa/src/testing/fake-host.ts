import {
  type AgentEvent,
  type Command,
  PROTOCOL_VERSION,
  type ProtocolEvent,
} from '@agent-bridge/protocol';
import type { SocketFactory, SocketHandlers, SocketLike } from '../transport/transport.js';

/** Test double for one WebSocket. Frames are delivered on a microtask, like a real socket. */
export class FakeSocket implements SocketLike {
  readonly sent: Command[] = [];
  closedWith: { code: number | undefined; reason: string | undefined } | undefined;
  readonly #handlers: SocketHandlers;
  readonly #host: FakeHost;
  /** When false the socket swallows frames silently (a dead mobile connection). */
  alive = true;

  constructor(host: FakeHost, handlers: SocketHandlers) {
    this.#host = host;
    this.#handlers = handlers;
  }

  open(): void {
    this.#handlers.open();
  }

  /** Push a raw frame to the client. */
  push(frame: unknown): void {
    const text = typeof frame === 'string' ? frame : JSON.stringify(frame);
    queueMicrotask(() => {
      if (this.alive && !this.closedWith) this.#handlers.message(text);
    });
  }

  /** The server closes the socket. */
  serverClose(code: number, reason = ''): void {
    this.closedWith = { code, reason };
    this.#handlers.close(code, reason);
  }

  send(data: string): void {
    if (!this.alive) return;
    const cmd = JSON.parse(data) as Command;
    this.sent.push(cmd);
    this.#host.handle(this, cmd);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
  }

  commands(type: Command['type']): Command[] {
    return this.sent.filter((c) => c.type === type);
  }
}

const caps = {
  interrupt: true,
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};

/**
 * In-memory host with the server's wire semantics: `hello` auth, `session.create` (respond, then
 * subscribe from 0), `sync` (replay, then respond, then live), per-session seq. Command handling can be
 * overridden per type with `override`.
 */
export class FakeHost {
  readonly sockets: FakeSocket[] = [];
  readonly logs = new Map<string, ProtocolEvent[]>();
  readonly #subs = new Map<string, Set<FakeSocket>>();
  token = 'tok';
  autoOpen = true;
  #nextSession = 0;
  readonly overrides = new Map<string, (socket: FakeSocket, cmd: Command) => void>();

  readonly connect: SocketFactory = (_url, handlers) => {
    const socket = new FakeSocket(this, handlers);
    this.sockets.push(socket);
    if (this.autoOpen) queueMicrotask(() => socket.open());
    return socket;
  };

  get last(): FakeSocket {
    const s = this.sockets.at(-1);
    if (!s) throw new Error('no socket yet');
    return s;
  }

  /** Replace the default handling of a command; `undefined` restores the default. */
  override(
    type: Command['type'],
    fn: ((socket: FakeSocket, cmd: Command) => void) | undefined,
  ): void {
    if (fn) this.overrides.set(type, fn);
    else this.overrides.delete(type);
  }

  handle(socket: FakeSocket, cmd: Command): void {
    const custom = this.overrides.get(cmd.type);
    if (custom) {
      custom(socket, cmd);
      return;
    }
    const ok = (result: unknown) => socket.push({ type: 'response', id: cmd.id, ok: true, result });
    switch (cmd.type) {
      case 'hello':
        if (cmd.data.token !== this.token) {
          socket.push({
            type: 'response',
            id: cmd.id,
            ok: false,
            error: { code: 'unauthorized', message: 'bad token' },
          });
          queueMicrotask(() => socket.serverClose(4401, 'unauthorized'));
          return;
        }
        ok({ protocolVersion: PROTOCOL_VERSION });
        return;
      case 'agents.list':
        ok({ agents: [{ id: 'mock', displayName: 'Mock', capabilities: caps }] });
        return;
      case 'session.create': {
        const id = `s${++this.#nextSession}`;
        this.logs.set(id, []);
        ok({ sessionId: id });
        this.#subscribe(socket, id);
        this.emit(id, {
          type: 'session.started',
          data: {
            agent: { id: 'mock', displayName: 'Mock' },
            capabilities: caps,
            workspace: { name: 'demo' },
          },
        });
        return;
      }
      case 'sync': {
        const log = this.logs.get(cmd.data.sessionId);
        if (!log) {
          socket.push({
            type: 'response',
            id: cmd.id,
            ok: false,
            error: { code: 'not_found', message: 'unknown session' },
          });
          return;
        }
        for (const e of log) if (e.seq > cmd.data.afterSeq) socket.push(e);
        ok({ lastSeq: log.length });
        this.#subscribe(socket, cmd.data.sessionId);
        return;
      }
      case 'prompt.send': {
        // Like the real server: the prompt is echoed into the log before the command resolves.
        const { sessionId, text } = cmd.data;
        if (this.logs.has(sessionId)) {
          const messageId = `user-${++this.#prompts}`;
          this.emit(sessionId, { type: 'message.delta', data: { messageId, role: 'user', text } });
          this.emit(sessionId, { type: 'message.done', data: { messageId } });
        }
        ok({});
        return;
      }
      default:
        ok({});
    }
  }

  /** Append an adapter event to a session's log and push it to live subscribers. */
  #prompts = 0;

  emit(sessionId: string, event: AgentEvent): ProtocolEvent {
    const log = this.logs.get(sessionId) ?? [];
    this.logs.set(sessionId, log);
    const stamped = {
      ...event,
      v: PROTOCOL_VERSION,
      seq: log.length + 1,
      sessionId,
      agentId: 'mock',
      ts: 0,
    } as ProtocolEvent;
    log.push(stamped);
    for (const s of this.#subs.get(sessionId) ?? []) if (!s.closedWith) s.push(stamped);
    return stamped;
  }

  #subscribe(socket: FakeSocket, sessionId: string): void {
    const set = this.#subs.get(sessionId) ?? new Set();
    set.add(socket);
    this.#subs.set(sessionId, set);
  }
}
