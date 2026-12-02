export interface RateLimiterOptions {
  /** Failures allowed per window before the key is blocked. Default 5. */
  maxFailures?: number;
  /** Window over which failures count. Default 60 s. */
  windowMs?: number;
  /** How long a key stays blocked. Default 5 min. */
  blockMs?: number;
  now?: () => number;
}

/** Counts authentication failures per key (remote address) and blocks noisy keys. */
export class FailureRateLimiter {
  readonly #entries = new Map<string, { failures: number[]; blockedUntil: number }>();
  readonly #max: number;
  readonly #window: number;
  readonly #block: number;
  readonly #now: () => number;

  constructor(opts: RateLimiterOptions = {}) {
    this.#max = opts.maxFailures ?? 5;
    this.#window = opts.windowMs ?? 60_000;
    this.#block = opts.blockMs ?? 5 * 60_000;
    this.#now = opts.now ?? Date.now;
  }

  isBlocked(key: string): boolean {
    const entry = this.#entries.get(key);
    if (!entry) return false;
    if (entry.blockedUntil > this.#now()) return true;
    if (entry.blockedUntil > 0) this.#entries.delete(key);
    return false;
  }

  /** Record a failure; returns true when the key is now blocked. */
  fail(key: string): boolean {
    const now = this.#now();
    const entry = this.#entries.get(key) ?? { failures: [], blockedUntil: 0 };
    entry.failures = entry.failures.filter((t) => t > now - this.#window);
    entry.failures.push(now);
    if (entry.failures.length >= this.#max) {
      entry.blockedUntil = now + this.#block;
      entry.failures = [];
    }
    this.#entries.set(key, entry);
    return entry.blockedUntil > now;
  }

  /** Forget failures after a success. */
  succeed(key: string): void {
    const entry = this.#entries.get(key);
    if (entry && entry.blockedUntil <= this.#now()) this.#entries.delete(key);
  }
}
