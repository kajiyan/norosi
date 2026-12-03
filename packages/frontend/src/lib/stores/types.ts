/**
 * Store abstraction interfaces for shared backend migration.
 *
 * These interfaces allow swapping between Upstash Redis (serverless)
 * and in-memory (development)
 * backends without changing consumer code.
 */

/**
 * Why `allowed` came back false. `'limit-exceeded'` is a real over-limit
 * decision returned as HTTP 429. `'store-unavailable'` signals that the
 * shared backend (Upstash) threw and the wrapper applied a fail-closed
 * default — callers surface this as HTTP 503 rather than treating it as
 * the user's fault.
 */
export type RateLimitBlockedReason = 'limit-exceeded' | 'store-unavailable';

export interface RateLimitAllowedResult {
  allowed: true;
  remaining: number;
}

export interface RateLimitBlockedResult {
  allowed: false;
  remaining: 0;
  retryAfter: number;
  reason: RateLimitBlockedReason;
}

export type RateLimitResult = RateLimitAllowedResult | RateLimitBlockedResult;

export interface NonceConsumeStore {
  /** Atomically consume a nonce. Returns true on first consumption, false if already consumed. */
  consume(nonce: string, ttlMs: number): Promise<boolean>;
  /** Clear all entries (for testing only). */
  clear(): Promise<void>;
}

export interface RateLimitStore {
  /** Check and increment rate limit counter. Returns whether the request is allowed. */
  check(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
  /** Clear all entries (for testing only). */
  clear(): Promise<void>;
}
