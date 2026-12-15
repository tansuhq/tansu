/**
 * Counts failures per key in a fixed window. A key with `limit` failures in
 * its window is blocked until the window ends. In memory: the instance is one
 * process, and a restart forgetting the counts is acceptable.
 */
export class FailureLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #maxKeys: number;
  readonly #entries = new Map<string, { count: number; start: number }>();

  constructor({
    limit,
    windowMs,
    now = Date.now,
    maxKeys = 10_000,
  }: { limit: number; windowMs: number; now?: () => number; maxKeys?: number }) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
    this.#maxKeys = maxKeys;
  }

  /** Milliseconds until `key` may try again, or 0 when it may now. */
  retryAfter(key: string): number {
    const entry = this.#live(key);
    if (!entry || entry.count < this.#limit) return 0;
    return entry.start + this.#windowMs - this.#now();
  }

  fail(key: string): void {
    const entry = this.#live(key);
    if (entry) {
      entry.count++;
      return;
    }
    if (this.#entries.size >= this.#maxKeys) this.#prune();
    this.#entries.set(key, { count: 1, start: this.#now() });
  }

  /** Takes back one failure, for an attempt counted before its outcome was known. */
  forgive(key: string): void {
    const entry = this.#live(key);
    if (entry && --entry.count <= 0) this.#entries.delete(key);
  }

  reset(key: string): void {
    this.#entries.delete(key);
  }

  get size(): number {
    return this.#entries.size;
  }

  #live(key: string) {
    const entry = this.#entries.get(key);
    if (entry && this.#now() - entry.start >= this.#windowMs) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry;
  }

  // Expired windows first; if every window is live, the oldest goes, so a
  // flood of new keys cannot grow the map without bound.
  #prune() {
    const now = this.#now();
    for (const [key, entry] of this.#entries) if (now - entry.start >= this.#windowMs) this.#entries.delete(key);
    if (this.#entries.size >= this.#maxKeys) {
      const oldest = this.#entries.keys().next();
      if (!oldest.done) this.#entries.delete(oldest.value);
    }
  }
}
