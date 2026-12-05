import type { ContextRef } from '@agent-bridge/protocol';
import { type KeyValueStore, loadSessions, saveDraft, saveSessions } from './state/persist.js';
import type { AppState } from './state/reducer.js';
import type { Store } from './state/store.js';
import {
  type Inbound,
  RequestError,
  Transport,
  type TransportOptions,
} from './transport/transport.js';

function persistKey(state: AppState): string {
  const live = state.order.flatMap((id) => {
    const s = state.sessions[id];
    return s && !s.lost ? [`${id}:${s.title ?? ''}`] : [];
  });
  return `${JSON.stringify(live)}|${state.activeSessionId ?? ''}`;
}

export type ClientOptions = Omit<TransportOptions, 'onState' | 'onInbound' | 'onOpen'> & {
  store: Store;
  /** Where session ids are remembered across reloads. */
  storage?: KeyValueStore;
};

/**
 * Glue between the transport and the store: folds inbound events into state, re-syncs every known
 * session after (re)connecting, and turns user intents into commands. All UI goes through here.
 */
export class Client {
  readonly #store: Store;
  readonly #transport: Transport;
  readonly #unsubscribe: (() => void) | undefined;
  readonly #storage: KeyValueStore | undefined;
  /** Optimistic prompts this page sent, for retry: localId -> what was sent. */
  readonly #prompts = new Map<string, { text: string; context: ContextRef[] }>();
  /**
   * Sessions removed on this page. The server keeps this connection subscribed (there is no
   * unsubscribe), so their later events are dropped here instead of re-creating them. After a
   * reconnect they are not synced again, since only remembered sessions are.
   */
  readonly #forgotten = new Set<string>();
  #nextLocal = 0;

  constructor({ store, storage, ...transport }: ClientOptions) {
    this.#store = store;
    this.#storage = storage;
    this.#transport = new Transport({
      ...transport,
      onState: (state) => store.dispatch({ type: 'connection', state }),
      onInbound: (m) => this.#inbound(m),
      onOpen: () => this.#opened(),
    });
    if (storage) {
      const saved = loadSessions(storage);
      for (const s of [...saved.sessions].reverse()) {
        store.dispatch({
          type: 'session.add',
          sessionId: s.id,
          agentId: s.agentId,
          ...(s.title ? { title: s.title } : {}),
        });
      }
      if (saved.active) store.dispatch({ type: 'session.select', sessionId: saved.active });
      // Write only when the saved shape changes, not on every streamed event.
      let lastKey = persistKey(store.getState());
      this.#unsubscribe = store.subscribe(() => {
        const next = store.getState();
        const key = persistKey(next);
        if (key !== lastKey) saveSessions(storage, next);
        lastKey = key;
      });
    }
  }

  start(): void {
    this.#transport.start();
  }

  stop(): void {
    this.#transport.stop();
    this.#unsubscribe?.();
  }

  /** Page visible again / network back. */
  wake(): void {
    this.#transport.wake();
  }

  select(sessionId: string | undefined): void {
    this.#store.dispatch({ type: 'session.select', sessionId });
  }

  rename(sessionId: string, title: string): void {
    this.#store.dispatch({ type: 'session.rename', sessionId, title });
  }

  /** Forget a session on this device (the host keeps it until it ends). Drops its draft too. */
  forget(sessionId: string): void {
    this.#forgotten.add(sessionId);
    this.#store.dispatch({ type: 'session.remove', sessionId });
    if (this.#storage) saveDraft(this.#storage, sessionId, { text: '', context: [] });
  }

  dismissNotice(): void {
    this.#store.dispatch({ type: 'notice', text: undefined });
  }

  async createSession(agentId: string, model?: string): Promise<string | undefined> {
    const data = model === undefined ? { agentId } : { agentId, model };
    return this.#run(async () => {
      const { sessionId } = await this.#transport.request('session.create', data);
      this.#store.dispatch({ type: 'session.add', sessionId, agentId, select: true });
      return sessionId;
    });
  }

  /**
   * Send a prompt. It shows at once as an optimistic item that the host's echo replaces; if the host
   * rejects it, the item is marked failed and can be retried or discarded. Returns true when accepted.
   */
  async sendPrompt(sessionId: string, text: string, context: ContextRef[] = []): Promise<boolean> {
    const localId = `local-${++this.#nextLocal}`;
    this.#prompts.set(localId, { text, context });
    this.#store.dispatch({
      type: 'prompt.pending',
      sessionId,
      localId,
      text,
      ...(context.length ? { context } : {}),
    });
    return this.#deliver(sessionId, localId);
  }

  /** Send a failed prompt again. */
  async retryPrompt(sessionId: string, localId: string): Promise<boolean> {
    if (!this.#prompts.has(localId)) return false;
    this.#store.dispatch({ type: 'prompt.retry', sessionId, localId });
    return this.#deliver(sessionId, localId);
  }

  /** Drop a failed prompt; returns what it said (e.g. to edit it in the composer). */
  discardPrompt(
    sessionId: string,
    localId: string,
  ): { text: string; context: ContextRef[] } | undefined {
    const sent = this.#prompts.get(localId);
    this.#prompts.delete(localId);
    this.#store.dispatch({ type: 'prompt.discard', sessionId, localId });
    return sent;
  }

  async #deliver(sessionId: string, localId: string): Promise<boolean> {
    const sent = this.#prompts.get(localId);
    if (!sent) return false;
    const { text, context } = sent;
    const data = context.length ? { sessionId, text, context } : { sessionId, text };
    const ok = (await this.#run(() => this.#transport.request('prompt.send', data))) !== undefined;
    if (ok) {
      this.#prompts.delete(localId);
    } else {
      // Still waiting for an echo means the host never took it (an echo would have replaced it).
      const item = this.#store
        .getState()
        .sessions[sessionId]?.items.find(
          (i) => i.kind === 'message' && i.id === localId && i.delivery !== undefined,
        );
      if (item) this.#store.dispatch({ type: 'prompt.failed', sessionId, localId });
      else this.#prompts.delete(localId);
    }
    return ok;
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.#run(() => this.#transport.request('interrupt', { sessionId }));
  }

  async respond(sessionId: string, requestId: string, optionId: string): Promise<void> {
    try {
      await this.#transport.request('permission.respond', { sessionId, requestId, optionId });
      this.#store.dispatch({ type: 'permission.answered', sessionId, requestId, optionId });
    } catch (e) {
      // Already answered elsewhere or the turn is over: the card can no longer be acted on.
      if (e instanceof RequestError && (e.code === 'not_found' || e.code === 'bad_request')) {
        this.#store.dispatch({ type: 'permission.closed', sessionId, requestId });
      }
      this.#notice(e);
    }
  }

  async searchFiles(query: string, limit?: number): Promise<string[]> {
    const data = limit === undefined ? { query } : { query, limit };
    const result = await this.#run(() => this.#transport.request('files.search', data));
    return result?.files.map((f) => f.path) ?? [];
  }

  async #run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      this.#notice(e);
      return undefined;
    }
  }

  #notice(e: unknown): void {
    if (e instanceof RequestError && (e.code === 'disconnected' || e.code === 'timeout')) {
      const text =
        e.code === 'disconnected'
          ? 'Not connected to your computer. Retrying…'
          : 'Your computer did not answer in time.';
      this.#store.dispatch({ type: 'notice', text, level: 'warn' });
      return;
    }
    const text = e instanceof Error ? e.message : 'Something went wrong';
    this.#store.dispatch({ type: 'notice', text, level: 'error' });
  }

  #inbound(m: Inbound): void {
    const sessionId = m.kind === 'event' ? m.event.sessionId : m.envelope.sessionId;
    if (this.#forgotten.has(sessionId)) return;
    if (m.kind === 'event') {
      this.#store.dispatch({ type: 'event', event: m.event });
      this.#resyncIfGap(m.event.sessionId);
    } else {
      // Unknown types get a fallback card; invalid payloads only advance seq.
      this.#store.dispatch({
        type: 'foreign',
        envelope: m.envelope,
        render: m.reason === 'unknown',
      });
      this.#resyncIfGap(m.envelope.sessionId);
    }
  }

  #resyncIfGap(sessionId: string): void {
    const s = this.#store.getState().sessions[sessionId];
    if (s?.needsSync && !s.syncing) void this.#sync(sessionId);
  }

  #opened(): void {
    void this.#transport.request('agents.list', {}).then(
      ({ agents }) => this.#store.dispatch({ type: 'agents', agents }),
      (e: unknown) => this.#notice(e),
    );
    const { sessions, order } = this.#store.getState();
    for (const id of order) if (!sessions[id]?.lost) void this.#sync(id);
  }

  async #sync(sessionId: string): Promise<void> {
    const s = this.#store.getState().sessions[sessionId];
    if (!s) return;
    this.#store.dispatch({ type: 'sync.started', sessionId });
    try {
      await this.#transport.request('sync', { sessionId, afterSeq: s.lastSeq });
    } catch (e) {
      if (e instanceof RequestError && e.code === 'not_found') {
        this.#store.dispatch({ type: 'session.lost', sessionId, message: e.message });
      }
      // Disconnects are retried by the next `onOpen`.
    } finally {
      this.#store.dispatch({ type: 'sync.done', sessionId });
    }
  }
}
