import type { NonceConsumeStore } from '../types';

/**
 * In-memory nonce consumption store.
 * Tracks consumed nonces with TTL-based auto-cleanup.
 * Suitable for development and single-instance deployments.
 */
export class MemoryNonceConsumeStore implements NonceConsumeStore {
  private consumed = new Map<string, number>(); // nonce → expiry timestamp
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      for (const [nonce, expiry] of this.consumed) {
        if (now > expiry) this.consumed.delete(nonce);
      }
    }, 60_000);
    // Allow process to exit without waiting for cleanup
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  async consume(nonce: string, ttlMs: number): Promise<boolean> {
    if (this.consumed.has(nonce)) return false;
    this.consumed.set(nonce, Date.now() + ttlMs);
    return true;
  }

  async clear(): Promise<void> {
    this.consumed.clear();
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.consumed.clear();
  }
}
