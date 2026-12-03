import type { Redis } from '@upstash/redis';
import type { RateLimitStore, RateLimitResult } from '../types';

const KEY_PREFIX = 'norosi:rl:';

/**
 * Atomic rate limit Lua script.
 * INCR + PEXPIRE in a single command to prevent race conditions.
 * Handles crash recovery: if a key has no TTL (pttl == -1), PEXPIRE is re-applied.
 */
const RATE_LIMIT_SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])

local current = redis.call('INCR', key)
if current == 1 then
  redis.call('PEXPIRE', key, windowMs)
else
  local pttl = redis.call('PTTL', key)
  if pttl == -1 then
    redis.call('PEXPIRE', key, windowMs)
  end
end

local pttl = redis.call('PTTL', key)
return {current, pttl}
`;

function parseRateLimitWireResult(result: unknown, windowMs: number): [number, number] {
  if (!Array.isArray(result) || result.length !== 2) {
    throw new Error('Invalid rate-limit store response');
  }

  const [count, pttl] = result;
  if (
    !Number.isSafeInteger(count) ||
    (count as number) < 1 ||
    !Number.isSafeInteger(pttl) ||
    (pttl as number) < 0 ||
    (pttl as number) > windowMs
  ) {
    // Do not include wire values: the fail-closed wrapper deliberately logs only
    // a closed operation/reason and must not expose backend response detail.
    throw new Error('Invalid rate-limit store response');
  }

  return [count as number, pttl as number];
}

/**
 * Upstash Redis rate limiting store.
 * Uses Lua script for atomic fixed-window rate limiting.
 */
export class UpstashRateLimitStore implements RateLimitStore {
  constructor(private redis: Redis) {}

  async check(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(windowMs) ||
      windowMs < 1
    ) {
      throw new Error('Invalid rate-limit store arguments');
    }

    const redisKey = `${KEY_PREFIX}${key}`;
    const wireResult = await this.redis.eval(RATE_LIMIT_SCRIPT, [redisKey], [limit, windowMs]);
    const [count, pttl] = parseRateLimitWireResult(wireResult, windowMs);

    if (count > limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil(pttl / 1000)),
        reason: 'limit-exceeded',
      };
    }

    return {
      allowed: true,
      remaining: limit - count,
    };
  }

  async clear(): Promise<void> {
    // No-op: keys auto-expire via TTL.
  }
}
