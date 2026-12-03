import type { NonceConsumeStore, RateLimitStore } from './types';
import { MemoryNonceConsumeStore } from './memory/MemoryNonceConsumeStore';
import { MemoryRateLimitStore } from './memory/MemoryRateLimitStore';

export type { NonceConsumeStore, RateLimitStore, RateLimitResult } from './types';

let _nonceStore: NonceConsumeStore | null = null;
let _rateLimitStore: RateLimitStore | null = null;

function isUpstashConfigured(): boolean {
  return !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

/**
 * Refuse to fall back to in-memory stores in production. With multi-instance
 * Lambda, a per-process in-memory rate-limit / nonce store fails open across
 * cold starts (replay possible, brute force unrestricted). Issue #60 makes
 * this a hard requirement; the check is lazy (called from each getter) so
 * `next build` doesn't crash during static analysis.
 */
function assertSharedStoreInProduction(kind: 'rate-limit' | 'nonce'): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (isUpstashConfigured()) return;
  const missing = [
    !process.env.UPSTASH_REDIS_REST_URL && 'UPSTASH_REDIS_REST_URL',
    !process.env.UPSTASH_REDIS_REST_TOKEN && 'UPSTASH_REDIS_REST_TOKEN',
  ]
    .filter(Boolean)
    .join(', ');
  throw new Error(
    `[NOROSI] Production requires Upstash for the ${kind} store. Missing env vars: ${missing}. ` +
      `Set them in the deploy environment (see packages/infra/.env.example) — in-memory stores cannot ` +
      `be used in production because they reset on cold start and do not share state across Lambda instances.`,
  );
}

/**
 * Get the nonce consumption store singleton.
 * Auto-selects backend: Upstash > Memory (based on env vars).
 * Throws in production if Upstash env vars are not configured (Issue #60).
 */
export function getNonceConsumeStore(): NonceConsumeStore {
  if (!_nonceStore) {
    assertSharedStoreInProduction('nonce');
    if (isUpstashConfigured()) {
      // Dynamic require to avoid loading @upstash/redis ESM in test environments
      const { getUpstashClient } = require('./upstash/upstashClient');
      const { UpstashNonceConsumeStore } = require('./upstash/UpstashNonceConsumeStore');
      _nonceStore = new UpstashNonceConsumeStore(getUpstashClient());
    } else {
      _nonceStore = new MemoryNonceConsumeStore();
    }
  }
  return _nonceStore!;
}

/**
 * Get the rate limiting store singleton.
 * Auto-selects backend: Upstash > Memory (based on env vars).
 * Throws in production if Upstash env vars are not configured (Issue #60).
 */
export function getRateLimitStore(): RateLimitStore {
  if (!_rateLimitStore) {
    assertSharedStoreInProduction('rate-limit');
    if (isUpstashConfigured()) {
      // Dynamic require to avoid loading @upstash/redis ESM in test environments
      const { getUpstashClient } = require('./upstash/upstashClient');
      const { UpstashRateLimitStore } = require('./upstash/UpstashRateLimitStore');
      _rateLimitStore = new UpstashRateLimitStore(getUpstashClient());
    } else {
      _rateLimitStore = new MemoryRateLimitStore();
    }
  }
  return _rateLimitStore!;
}

/** Reset singletons (for testing only). */
export function _resetStores(): void {
  _nonceStore = null;
  _rateLimitStore = null;
}
