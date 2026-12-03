interface CacheEntry {
  elevation: number;
  at: number;
  accessCount: number;
  lastAccess: number;
}

class ElevationCache {
  private cache = new Map<string, CacheEntry>();
  private readonly MAX_SIZE = 1000;
  private readonly TTL_MS = 5 * 60 * 1000; // 5 minutes
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor() {
    // Start cleanup interval
    this.cleanupInterval = setInterval(
      () => {
        this.cleanup();
      },
      10 * 60 * 1000,
    ); // Clean every 10 minutes
  }

  get(key: string): number | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    const now = Date.now();
    if (now - entry.at > this.TTL_MS) {
      this.cache.delete(key);
      return null;
    }

    // Update access tracking for LRU
    entry.accessCount++;
    entry.lastAccess = now;

    return entry.elevation;
  }

  set(key: string, elevation: number): void {
    const now = Date.now();

    // Enforce size limit with LRU eviction
    if (this.cache.size >= this.MAX_SIZE && !this.cache.has(key)) {
      this.evictLRU();
    }

    this.cache.set(key, {
      elevation,
      at: now,
      accessCount: 1,
      lastAccess: now,
    });
  }

  private cleanup(): void {
    const now = Date.now();
    const toDelete: string[] = [];

    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.at > this.TTL_MS) {
        toDelete.push(key);
      }
    }

    toDelete.forEach((key) => this.cache.delete(key));

    if (toDelete.length > 0) {
      console.log(
        `[ElevationCache] Cleaned up ${toDelete.length} expired entries. Cache size: ${this.cache.size}`,
      );
    }
  }

  private evictLRU(): void {
    let oldestKey = '';
    let oldestTime = Date.now();

    for (const [key, entry] of this.cache.entries()) {
      if (entry.lastAccess < oldestTime) {
        oldestTime = entry.lastAccess;
        oldestKey = key;
      }
    }

    if (oldestKey) {
      this.cache.delete(oldestKey);
    }
  }

  // For testing purposes
  clear(): void {
    this.cache.clear();
  }

  // Get cache stats
  getStats() {
    return {
      size: this.cache.size,
      maxSize: this.MAX_SIZE,
      ttlMs: this.TTL_MS,
    };
  }

  // Cleanup on shutdown
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.cache.clear();
  }
}

// Singleton instance
export const elevationCache = new ElevationCache();

export function keyFor(lat: number, lon: number) {
  const rLat = Math.round(lat * 50) / 50;
  const rLon = Math.round(lon * 50) / 50;
  return `${rLat},${rLon}`;
}
