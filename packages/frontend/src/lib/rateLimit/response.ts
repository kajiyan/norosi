import { NextResponse } from 'next/server';
import { ErrorCode } from '@/lib/errors/SecureErrorHandler';
import type { PolicyRateLimitResult } from '@/lib/rateLimit/policies.server';
import { emitRateLimitBlocked } from '@/lib/observability/rateLimitMetrics';

export type RateLimitSuccessHeaders = {
  'X-RateLimit-Remaining': string;
  'X-RateLimit-Scope': 'ip' | 'wallet' | 'both';
};

export interface RateLimitErrorOpts {
  /** Route-entry UUID shared by the response body/header and the EMF event. */
  requestId: string;
  /** User-facing message returned with HTTP 429 (real over-limit). */
  message429: string;
  /**
   * User-facing message returned with HTTP 503 (shared store unavailable —
   * fail-closed path from Issue #60). Falls back to a generic string if omitted.
   */
  message503?: string;
}

function normalizeRetryAfter(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : 60;
}

/**
 * Expose the effective quota after one or two successful policy checks.
 *
 * Multi-tier routes are constrained by the tier with the fewest remaining
 * requests. When both the IP and wallet tiers are equally restrictive, the
 * response says `both` instead of arbitrarily naming whichever check ran last.
 *
 * This helper intentionally does not set Cache-Control: caller-specific quota
 * headers must only be attached by routes whose response is already no-store.
 */
export function rateLimitSuccessHeaders(
  first: PolicyRateLimitResult,
  second?: PolicyRateLimitResult,
): RateLimitSuccessHeaders {
  const results = second === undefined ? [first] : [first, second];
  if (results.some((result) => !result.allowed)) {
    throw new Error('rateLimitSuccessHeaders requires allowed rate-limit results');
  }
  if (results.some((result) => !Number.isSafeInteger(result.remaining) || result.remaining < 0)) {
    throw new Error('rateLimitSuccessHeaders requires non-negative safe-integer remaining values');
  }

  const remaining = Math.min(...results.map((result) => result.remaining));
  const limitingKinds = new Set(
    results
      .filter((result) => result.remaining === remaining)
      .map((result) => result.rateLimitMetric.kind),
  );
  const scope =
    limitingKinds.has('ip') && limitingKinds.has('wallet')
      ? 'both'
      : (limitingKinds.values().next().value ?? first.rateLimitMetric.kind);

  return {
    'X-RateLimit-Remaining': String(remaining),
    'X-RateLimit-Scope': scope,
  };
}

/**
 * Build a NextResponse from a {@link PolicyRateLimitResult} when it is not
 * `allowed`. Requiring policy metadata makes the blocked HTTP response, scope
 * header, and route-impact metric one inseparable contract.
 *
 * Returns `null` if `result.allowed` is true so callers can write
 * `const blocked = rateLimitErrorResponse(...); if (blocked) return blocked;`.
 *
 * The distinction between 429 and 503 lives on the result's required `reason`
 * discriminant:
 *  - `reason === 'store-unavailable'` → 503 + `ErrorCode.SERVICE_UNAVAILABLE`
 *  - `reason === 'limit-exceeded'` → 429 + `ErrorCode.RATE_LIMIT_EXCEEDED`
 *
 * Body shape is shared by every typed rate-limit policy route.
 * Headers always include `Retry-After`, `X-RateLimit-Remaining: 0`,
 * `X-Request-Id`, `Cache-Control: no-store`, and the blocked
 * `X-RateLimit-Scope`.
 */
export function rateLimitErrorResponse(
  result: PolicyRateLimitResult,
  opts: RateLimitErrorOpts,
): NextResponse | null {
  if (result.allowed) return null;

  const isDegraded = result.reason === 'store-unavailable';
  const status = isDegraded ? 503 : 429;
  const retryAfter = normalizeRetryAfter(result.retryAfter);

  const body: Record<string, unknown> = {
    error: isDegraded ? ErrorCode.SERVICE_UNAVAILABLE : ErrorCode.RATE_LIMIT_EXCEEDED,
    message: isDegraded
      ? (opts.message503 ?? 'Service temporarily unavailable. Please retry shortly.')
      : opts.message429,
    retryAfter,
    timestamp: new Date().toISOString(),
    requestId: opts.requestId,
  };

  emitRateLimitBlocked(
    isDegraded ? 'store-unavailable' : 'limit-exceeded',
    result.rateLimitMetric,
    opts.requestId,
  );

  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Retry-After': String(retryAfter),
      'X-RateLimit-Remaining': '0',
      'X-Request-Id': opts.requestId,
      'X-RateLimit-Scope': result.rateLimitMetric.kind,
    },
  });
}
