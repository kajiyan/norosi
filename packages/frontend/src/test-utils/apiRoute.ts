/**
 * Shared test fixtures for Next.js App Router API route integration tests
 * (Issue #116). Use under `@jest-environment node`.
 *
 * Mock boundary: tests mock `@/lib/stores.getRateLimitStore()` so that
 * `@/lib/rateLimit.checkRateLimit` runs as the real fail-closed wrapper
 * (catches store throws, emits `emitSharedStoreFailure`, returns the
 * `reason: 'store-unavailable'` shape consumed by `rateLimitErrorResponse`).
 */

import { NextRequest } from 'next/server';
import type { RateLimitResult } from '@/lib/stores';

// Re-exported from the dependency-free helper so existing `@jest-environment
// node` route tests keep importing `mockEnv` from here, while jsdom unit tests
// can import it from `@/test-utils/env` without pulling in `next/server`.
import { mockEnv } from './env';
export { mockEnv };

/**
 * Mock return value for an allowed rate-limit check. Zero is valid for every
 * policy (the current request consumed the final available slot), so this
 * fixture remains realistic even for the 5/min wallet tier.
 */
export const ALLOWED_STORE: RateLimitResult = { allowed: true, remaining: 0 };

/**
 * Mock return value for a 429 rate-limit hit. `retryAfter=42` lets tests
 * assert the exact `Retry-After` header / `body.retryAfter` propagation.
 * The required reason discriminant prevents an over-limit result from being
 * confused with the fail-closed store-unavailable path.
 */
export const OVER_LIMIT_STORE: RateLimitResult = {
  allowed: false,
  remaining: 0,
  retryAfter: 42,
  reason: 'limit-exceeded',
};

interface BuildRequestOptions {
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
}

/**
 * Build a `NextRequest` for route-handler tests.
 *
 * Defaults `x-forwarded-for: 127.0.0.1` so the real `getClientId()` returns
 * a deterministic bucket key. `getClientId`'s `127.0.0.1` fallback only
 * fires in development, not under `NODE_ENV=test`, so without this header
 * the bucket would be `'unknown'`. Use `options.headers` to override.
 */
export function buildJsonRequest(
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
  options?: BuildRequestOptions,
): NextRequest {
  const headers = new Headers({
    'x-forwarded-for': '127.0.0.1',
    ...options?.headers,
  });
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  if (options?.cookies) {
    const cookieValue = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    if (cookieValue) headers.set('cookie', cookieValue);
  }

  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/**
 * Common env guard for tests that rely on the real `getClientId()`.
 *
 * Without this, a stray `TRUST_PROXY_HEADER` env in CI/local would steer
 * `getClientId` into its trusted-header branch, breaking bucket-key asserts
 * that expect `x-forwarded-for` to win. Returns a restore fn so callers can
 * push it onto a `restoreFns[]` LIFO.
 */
export function applyDeterministicClientIdGuards(): () => void {
  return mockEnv({ TRUST_PROXY_HEADER: undefined });
}

/**
 * Assert the rate-limit header contract for both 429 and 503 responses
 * produced by `rateLimitErrorResponse`.
 */
export function expectRateLimitHeaders(res: Response, retryAfter: string): void {
  expect(res.headers.get('Retry-After')).toBe(retryAfter);
  expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
}

/**
 * Read and parse a `NextResponse`'s JSON body as a plain object so tests
 * can assert against it without TypeScript narrowing noise.
 */
export async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}
