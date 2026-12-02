import type { AgentEvent } from '@agent-bridge/protocol';

type Listener = () => void;

/**
 * Drains an adapter's `events` iterable in the background so tests can wait on what arrives.
 * Stores raw values; validate them with `validateStream`.
 */
export class EventRecorder {
  readonly events: unknown[] = [];
  #closed = false;
  #error: unknown;
  readonly #listeners = new Set<Listener>();

  constructor(source: AsyncIterable<unknown>) {
    void this.#pump(source);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Error thrown by the iterator, if any. */
  get error(): unknown {
    return this.#error;
  }

  async #pump(source: AsyncIterable<unknown>): Promise<void> {
    try {
      for await (const event of source) {
        this.events.push(event);
        this.#notify();
      }
    } catch (err) {
      this.#error = err;
    } finally {
      this.#closed = true;
      this.#notify();
    }
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Index of the first event at or after `from` matching `predicate`. Rejects on timeout or close. */
  waitFor(
    predicate: (event: AgentEvent) => boolean,
    { from = 0, timeoutMs = 3000, what = 'event' } = {},
  ): Promise<number> {
    return this.#until(
      () => {
        for (let i = from; i < this.events.length; i++) {
          // Values are validated separately; the predicate only inspects shape.
          if (predicate(this.events[i] as AgentEvent)) return i;
        }
        if (this.#closed) throw new Error(`stream closed before ${what}`);
        return undefined;
      },
      `timed out after ${timeoutMs}ms waiting for ${what}`,
      timeoutMs,
    );
  }

  /** Resolves once the iterator completes. */
  waitForClose(timeoutMs = 3000): Promise<void> {
    return this.#until(
      () => (this.#closed ? true : undefined),
      `events did not complete within ${timeoutMs}ms`,
      timeoutMs,
    ).then(() => undefined);
  }

  #until<T>(check: () => T | undefined, timeoutMessage: string, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = (): boolean => {
        try {
          const value = check();
          if (value === undefined) return false;
          resolve(value);
        } catch (err) {
          reject(err);
        }
        return true;
      };
      if (run()) return;
      const listener = (): void => {
        if (run()) cleanup();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(timeoutMessage));
      }, timeoutMs);
      const cleanup = (): void => {
        clearTimeout(timer);
        this.#listeners.delete(listener);
      };
      this.#listeners.add(listener);
    });
  }
}
