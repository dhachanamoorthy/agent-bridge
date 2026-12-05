import {
  type CommandData,
  type CommandResult,
  type CommandType,
  type ErrorCode,
  LooseEnvelope,
  PROTOCOL_VERSION,
  type ProtocolEvent,
  parseResult,
  parseServerMessage,
  type Response,
} from '@agent-bridge/protocol';
import { type BackoffOptions, backoffDelay, DEFAULT_BACKOFF } from './backoff.js';

/** Application close codes the server uses (packages/server `CloseCode`). */
const CLOSE_INCOMPATIBLE = 4400;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_RATE_LIMITED = 4429;

/** Minimal socket surface; `browserSocket` adapts a real `WebSocket`, tests use a fake. */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SocketHandlers {
  open(): void;
  message(data: string): void;
  close(code: number, reason: string): void;
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => SocketLike;

export type ConnectionState =
  | { phase: 'connecting'; attempt: number }
  | { phase: 'open' }
  | { phase: 'waiting'; attempt: number; retryInMs: number }
  /** Terminal until the user acts (re-pair, update the app). */
  | { phase: 'failed'; reason: 'unauthorized' | 'incompatible'; message: string }
  | { phase: 'stopped' };

/** Something the server pushed that is not a response. */
export type Inbound =
  | { kind: 'event'; event: ProtocolEvent }
  /** Well-formed envelope whose type is unknown (newer server) or whose payload is invalid. */
  | { kind: 'foreign'; envelope: LooseEnvelope; reason: 'unknown' | 'invalid' };

export type RequestErrorCode = ErrorCode | 'disconnected' | 'timeout' | 'bad_response';

export class RequestError extends Error {
  readonly code: RequestErrorCode;
  constructor(code: RequestErrorCode, message: string) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
  }
}

export interface TransportOptions {
  url: string;
  token: string;
  connect: SocketFactory;
  client?: { name: string; version: string };
  onState(state: ConnectionState): void;
  onInbound(message: Inbound): void;
  /** Called after every successful `hello`: the place to `sync` sessions. */
  onOpen(): void;
  backoff?: BackoffOptions;
  /** Probe with `ping` when nothing was received for this long. Default 20 s. */
  heartbeatMs?: number;
  /** A probe unanswered for this long drops the socket. Default 10 s. */
  pingTimeoutMs?: number;
  /**
   * An attempt that has not completed `hello` within this long is abandoned and retried (a socket to an
   * unreachable host can sit in CONNECTING until the OS gives up, minutes on mobile). Default 10 s.
   */
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  random?: () => number;
}

interface Pending {
  type: CommandType;
  resolve(result: unknown): void;
  reject(error: RequestError): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * WebSocket client: `hello` handshake, request/response correlation, reconnect with jittered backoff,
 * app-level heartbeat (browsers cannot see ws ping frames) and an explicit `wake()` for when the tab
 * returns to the foreground or the network comes back.
 */
/** `wake` leaves an attempt younger than this alone; older ones are restarted. */
const WAKE_RESTART_MS = 2000;

export class Transport {
  readonly #opts: TransportOptions;
  readonly #pending = new Map<string, Pending>();
  #state: ConnectionState = { phase: 'stopped' };
  #socket: SocketLike | undefined;
  /** Bumped whenever a socket is abandoned so its late callbacks are ignored. */
  #generation = 0;
  #attempt = 0;
  #nextId = 0;
  #lastRx = 0;
  #probing = false;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #connectTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the current attempt started (`wake` restarts one that is not brand new). */
  #connectStartedAt = 0;
  #heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(opts: TransportOptions) {
    this.#opts = opts;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  start(): void {
    if (this.#state.phase !== 'stopped' && this.#state.phase !== 'failed') return;
    this.#attempt = 0;
    this.#connect();
  }

  stop(): void {
    this.#teardown('stopped');
    this.#setState({ phase: 'stopped' });
  }

  /** The page became visible or the network came back: retry now, or verify an open socket. */
  wake(): void {
    if (this.#state.phase === 'waiting') {
      clearTimeout(this.#retryTimer);
      this.#connect();
    } else if (
      this.#state.phase === 'connecting' &&
      Date.now() - this.#connectStartedAt >= WAKE_RESTART_MS
    ) {
      // A stalled attempt (e.g. started while the VPN was off) is replaced rather than waited out.
      this.#connect();
    } else if (this.#state.phase === 'open') {
      this.#probe();
    }
  }

  /** Send a command once connected. Rejects with `RequestError` (server error, disconnect, timeout). */
  request<T extends CommandType>(type: T, data: CommandData<T>): Promise<CommandResult<T>> {
    if (this.#state.phase !== 'open') {
      return Promise.reject(new RequestError('disconnected', 'not connected'));
    }
    return this.#send(type, data);
  }

  #send<T extends CommandType>(
    type: T,
    data: CommandData<T>,
    timeoutMs = this.#opts.requestTimeoutMs ?? 30_000,
  ): Promise<CommandResult<T>> {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new RequestError('disconnected', 'not connected'));
    const id = `c${++this.#nextId}`;
    return new Promise<CommandResult<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new RequestError('timeout', `${type} timed out`));
      }, timeoutMs);
      this.#pending.set(id, {
        type,
        resolve: resolve as (r: unknown) => void,
        reject,
        timer,
      });
      socket.send(JSON.stringify({ id, type, data }));
    });
  }

  #connect(): void {
    this.#teardown('disconnected');
    const generation = ++this.#generation;
    const live = (): boolean => generation === this.#generation;
    this.#setState({ phase: 'connecting', attempt: this.#attempt });
    this.#connectStartedAt = Date.now();
    this.#connectTimer = setTimeout(() => {
      if (live()) this.#drop('connect timeout');
    }, this.#opts.connectTimeoutMs ?? 10_000);
    this.#socket = this.#opts.connect(this.#opts.url, {
      open: () => {
        if (live()) this.#hello();
      },
      message: (text) => {
        if (live()) this.#receive(text);
      },
      close: (code, reason) => {
        if (live()) this.#closed(code, reason);
      },
    });
  }

  #hello(): void {
    this.#lastRx = Date.now();
    this.#send('hello', {
      protocolVersion: PROTOCOL_VERSION,
      client: this.#opts.client ?? { name: 'agent-bridge-pwa', version: PROTOCOL_VERSION },
      token: this.#opts.token,
    }).then(
      () => {
        clearTimeout(this.#connectTimer);
        this.#attempt = 0;
        this.#setState({ phase: 'open' });
        this.#startHeartbeat();
        this.#opts.onOpen();
      },
      (e: unknown) => {
        if (!(e instanceof RequestError)) return;
        if (e.code === 'unauthorized') this.#fail('unauthorized', e.message);
        else if (e.code === 'incompatible_version') this.#fail('incompatible', e.message);
        // rate_limited: the server closes the socket; `#closed` schedules the retry.
        else if (e.code !== 'rate_limited' && e.code !== 'disconnected') this.#drop('hello failed');
      },
    );
  }

  #receive(text: string): void {
    this.#lastRx = Date.now();
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      return;
    }
    const msg = parseServerMessage(input);
    if (msg.kind === 'response') {
      this.#settle(msg.response);
    } else if (msg.kind === 'event') {
      this.#opts.onInbound({ kind: 'event', event: msg.event });
    } else {
      // Unknown or invalid: still surface a well-formed envelope so seq advances and the UI can show
      // a fallback card. Anything without an envelope is dropped.
      const envelope = LooseEnvelope.safeParse(input);
      if (envelope.success) {
        this.#opts.onInbound({
          kind: 'foreign',
          envelope: envelope.data,
          reason: msg.kind === 'unknown' ? 'unknown' : 'invalid',
        });
      }
    }
  }

  #settle(response: Response): void {
    const pending = this.#pending.get(response.id);
    if (!pending) return;
    this.#pending.delete(response.id);
    clearTimeout(pending.timer);
    if (!response.ok) {
      pending.reject(new RequestError(response.error.code, response.error.message));
      return;
    }
    const result = parseResult(pending.type, response.result);
    if (result.kind === 'ok') pending.resolve(result.value);
    else pending.reject(new RequestError('bad_response', `bad ${pending.type} result`));
  }

  #closed(code: number, reason: string): void {
    this.#teardown('disconnected');
    if (this.#state.phase === 'failed' || this.#state.phase === 'stopped') return;
    if (code === CLOSE_UNAUTHORIZED || code === CLOSE_INCOMPATIBLE) {
      const reasonCode = code === CLOSE_UNAUTHORIZED ? 'unauthorized' : 'incompatible';
      this.#fail(reasonCode, reason || reasonCode);
      return;
    }
    const wasOpen = this.#state.phase === 'open';
    // A drop after a healthy session retries quickly; repeated failures back off. Rate limiting waits
    // the maximum.
    this.#attempt = code === CLOSE_RATE_LIMITED ? 30 : wasOpen ? 0 : this.#attempt + 1;
    const retryInMs = backoffDelay(
      this.#attempt,
      this.#opts.backoff ?? DEFAULT_BACKOFF,
      this.#opts.random ?? Math.random,
    );
    this.#setState({ phase: 'waiting', attempt: this.#attempt, retryInMs });
    this.#retryTimer = setTimeout(() => this.#connect(), retryInMs);
  }

  #fail(reason: 'unauthorized' | 'incompatible', message: string): void {
    this.#teardown('disconnected');
    this.#setState({ phase: 'failed', reason, message });
  }

  /** Abandon a socket we no longer trust (mobile OSes can leave dead sockets that never close). */
  #drop(reason: string): void {
    this.#generation++;
    this.#closed(1006, reason);
  }

  #startHeartbeat(): void {
    const every = this.#opts.heartbeatMs ?? 20_000;
    this.#heartbeat = setInterval(() => {
      if (Date.now() - this.#lastRx >= every) this.#probe();
    }, every);
  }

  #probe(): void {
    if (this.#probing || this.#state.phase !== 'open') return;
    this.#probing = true;
    const generation = this.#generation;
    this.#send('ping', {}, this.#opts.pingTimeoutMs ?? 10_000).then(
      () => {
        this.#probing = false;
      },
      (e: unknown) => {
        this.#probing = false;
        // Any response (even an error) proves liveness; only silence drops the socket.
        if (e instanceof RequestError && e.code === 'timeout' && generation === this.#generation) {
          this.#drop('heartbeat timeout');
        }
      },
    );
  }

  /** Close the current socket (if any) and fail everything waiting on it. */
  #teardown(code: 'disconnected' | 'stopped'): void {
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#connectTimer);
    clearInterval(this.#heartbeat);
    this.#heartbeat = undefined;
    this.#probing = false;
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      this.#generation++;
      try {
        socket.close(1000, code);
      } catch {
        // Already closed.
      }
    }
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new RequestError('disconnected', 'connection closed'));
      this.#pending.delete(id);
    }
  }

  #setState(state: ConnectionState): void {
    this.#state = state;
    this.#opts.onState(state);
  }
}

/** Adapt a browser `WebSocket` to `SocketLike`. */
export const browserSocket: SocketFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.onopen = () => handlers.open();
  ws.onmessage = (e: MessageEvent) => {
    if (typeof e.data === 'string') handlers.message(e.data);
  };
  ws.onclose = (e: CloseEvent) => handlers.close(e.code, e.reason);
  return {
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
  };
};
