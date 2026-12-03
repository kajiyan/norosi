import { Redis } from '@upstash/redis';

let client: Redis | null = null;

/**
 * Lazy-initialized Upstash Redis client singleton.
 * Reads UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN from environment.
 */
export function getUpstashClient(): Redis {
  if (!client) {
    client = Redis.fromEnv();
  }
  return client;
}
