import type { RateLimitStore, RateLimitResult } from '../types';

interface RateLimitEntry {
  count: number;
  resetTime: number;
  lastRequest: number;
}

/**
 * In-memory rate limiting store.
 * Fixed-window counter with TTL-based auto-cleanup.
 * Suitable for development and single-instance deployments.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private store = new Map<string, RateLimitEntry>();
  private readonly MAX_STORE_SIZE = 10000;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.cleanupInterval = setInterval(
      () => {
        this.cleanupExpiredEntries();
      },
      5 * 60 * 1000,
    );
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  async check(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(windowMs) ||
      windowMs < 1
    ) {
      throw new Error('Invalid rate-limit store arguments');
    }

    const now = Date.now();

    if (this.store.size > this.MAX_STORE_SIZE) {
      this.cleanupExpiredEntries();
    }

    const entry = this.store.get(key);

    // No entry exists or window has expired
    if (!entry || now >= entry.resetTime) {
      this.store.set(key, {
        count: 1,
        resetTime: now + windowMs,
        lastRequest: now,
      });
      return { allowed: true, remaining: limit - 1 };
    }

    // Limit exceeded
    if (entry.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil((entry.resetTime - now) / 1000)),
        reason: 'limit-exceeded',
      };
    }

    // Increment counter
    entry.count++;
    entry.lastRequest = now;
    this.store.set(key, entry);
    return { allowed: true, remaining: limit - entry.count };
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.store.clear();
  }

  private cleanupExpiredEntries(): void {
    const now = Date.now();
    const toDelete: string[] = [];

    for (const [key, entry] of this.store.entries()) {
      if (now >= entry.resetTime) {
        toDelete.push(key);
      }
    }

    toDelete.forEach((key) => this.store.delete(key));

    if (toDelete.length > 0) {
      console.debug(
        `[RateLimit] Cleaned up ${toDelete.length} expired entries. Store size: ${this.store.size}`,
      );
    }
  }
}
