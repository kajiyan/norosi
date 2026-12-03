import type { Redis } from '@upstash/redis';
import type { NonceConsumeStore } from '../types';

const KEY_PREFIX = 'norosi:nonce:';

/**
 * Upstash Redis nonce consumption store.
 * Uses SET NX EX for atomic single-use enforcement with auto-expiry.
 */
export class UpstashNonceConsumeStore implements NonceConsumeStore {
  constructor(private redis: Redis) {}

  async consume(nonce: string, ttlMs: number): Promise<boolean> {
    const ttlSec = Math.ceil(ttlMs / 1000);
    // SET key "1" NX EX ttl — returns "OK" if set (first consume), null if exists
    const result = await this.redis.set(`${KEY_PREFIX}${nonce}`, '1', { nx: true, ex: ttlSec });
    return result === 'OK';
  }

  async clear(): Promise<void> {
    // No-op: keys auto-expire via TTL. Full scan+delete is expensive in production.
  }
}
