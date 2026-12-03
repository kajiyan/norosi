/**
 * @jest-environment node
 *
 * `next/server` exports require a Node Web Request polyfill that jsdom does
 * not provide, so this suite runs under the Node environment.
 */
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '../response';
import type { PolicyRateLimitResult } from '../policies.server';
import { ErrorCode } from '@/lib/errors/SecureErrorHandler';
import { emitRateLimitBlocked } from '@/lib/observability/rateLimitMetrics';
import type { RateLimitRouteOperation } from '@/lib/observability/rateLimitMetrics';

jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: jest.fn(),
}));

const mockEmitRateLimitBlocked = jest.mocked(emitRateLimitBlocked);

function allowed(
  kind: 'ip' | 'wallet',
  remaining: number,
  routeOperation: RateLimitRouteOperation = 'signature',
): PolicyRateLimitResult {
  return {
    allowed: true,
    remaining,
    rateLimitMetric: {
      stage: 'test',
      routeOperation,
      kind,
    },
  };
}

describe('rateLimitSuccessHeaders', () => {
  it.each([
    ['ip', allowed('ip', 7), { remaining: '7', scope: 'ip' }],
    ['wallet', allowed('wallet', 4), { remaining: '4', scope: 'wallet' }],
  ] as const)('exposes a single %s tier', (_label, result, expected) => {
    expect(rateLimitSuccessHeaders(result)).toEqual({
      'X-RateLimit-Remaining': expected.remaining,
      'X-RateLimit-Scope': expected.scope,
    });
  });

  it.each([
    ['IP', allowed('ip', 0), allowed('wallet', 4), 'ip'],
    ['wallet', allowed('ip', 4), allowed('wallet', 0), 'wallet'],
  ] as const)('selects the lower %s tier', (_label, ip, wallet, scope) => {
    expect(rateLimitSuccessHeaders(ip, wallet)).toEqual({
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Scope': scope,
    });
  });

  it('reports both when the IP and wallet tiers tie', () => {
    expect(rateLimitSuccessHeaders(allowed('ip', 2), allowed('wallet', 2))).toEqual({
      'X-RateLimit-Remaining': '2',
      'X-RateLimit-Scope': 'both',
    });
  });

  it('keeps a single scope when two checks of the same kind tie', () => {
    expect(rateLimitSuccessHeaders(allowed('ip', 2), allowed('ip', 2, 'og-generation'))).toEqual({
      'X-RateLimit-Remaining': '2',
      'X-RateLimit-Scope': 'ip',
    });
  });

  it('rejects a blocked result instead of presenting it as success metadata', () => {
    expect(() =>
      rateLimitSuccessHeaders({
        allowed: false,
        remaining: 0,
        retryAfter: 30,
        reason: 'limit-exceeded',
        rateLimitMetric: {
          stage: 'test',
          routeOperation: 'weather',
          kind: 'ip',
        },
      }),
    ).toThrow('rateLimitSuccessHeaders requires allowed rate-limit results');
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects malformed success remaining=%p',
    (remaining) => {
      expect(() => rateLimitSuccessHeaders(allowed('ip', remaining))).toThrow(
        'rateLimitSuccessHeaders requires non-negative safe-integer remaining values',
      );
    },
  );
});

describe('rateLimitErrorResponse', () => {
  const reqId = 'test-request-id';
  const ipMetric = {
    stage: 'test',
    routeOperation: 'weather',
    kind: 'ip',
  } as const;

  beforeEach(() => {
    mockEmitRateLimitBlocked.mockClear();
  });

  it('returns null when the request is allowed', () => {
    const result = rateLimitErrorResponse(
      {
        allowed: true,
        remaining: 3,
        rateLimitMetric: {
          stage: 'dev',
          routeOperation: 'weather',
          kind: 'ip',
        },
      },
      { requestId: reqId, message429: 'should not appear' },
    );
    expect(result).toBeNull();
    expect(mockEmitRateLimitBlocked).not.toHaveBeenCalled();
  });

  it('returns 429 with RATE_LIMIT_EXCEEDED when reason is limit-exceeded', async () => {
    const response = rateLimitErrorResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfter: 30,
        reason: 'limit-exceeded',
        rateLimitMetric: ipMetric,
      },
      { requestId: reqId, message429: 'Too many requests from this IP.' },
    );
    expect(response).not.toBeNull();
    expect(response!.status).toBe(429);
    expect(response!.headers.get('Retry-After')).toBe('30');
    expect(response!.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(response!.headers.get('Cache-Control')).toBe('no-store');
    expect(response!.headers.get('X-Request-Id')).toBe(reqId);
    const body = await response!.json();
    expect(body.error).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);
    expect(body.message).toBe('Too many requests from this IP.');
    expect(body.retryAfter).toBe(30);
    expect(body.requestId).toBe(reqId);
  });

  it('returns 503 with SERVICE_UNAVAILABLE when reason is store-unavailable', async () => {
    const response = rateLimitErrorResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfter: 60,
        reason: 'store-unavailable',
        rateLimitMetric: ipMetric,
      },
      {
        requestId: reqId,
        message429: 'should not appear',
        message503: 'Rate-limit backend down, retry.',
      },
    );
    expect(response).not.toBeNull();
    expect(response!.status).toBe(503);
    expect(response!.headers.get('Retry-After')).toBe('60');
    const body = await response!.json();
    expect(body.error).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(body.message).toBe('Rate-limit backend down, retry.');
    expect(body.retryAfter).toBe(60);
  });

  it('falls back to a default message503 when none is provided', async () => {
    const response = rateLimitErrorResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfter: 60,
        reason: 'store-unavailable',
        rateLimitMetric: ipMetric,
      },
      { requestId: reqId, message429: 'should not appear' },
    );
    const body = await response!.json();
    expect(body.message).toBe('Service temporarily unavailable. Please retry shortly.');
  });

  it.each([undefined, 0, -1, Number.NaN, 1.5])(
    'defaults both Retry-After representations to 60 when retryAfter=%p',
    async (retryAfter) => {
      const response = rateLimitErrorResponse(
        {
          allowed: false,
          remaining: 0,
          retryAfter,
          reason: 'limit-exceeded',
          rateLimitMetric: ipMetric,
        } as unknown as PolicyRateLimitResult,
        { requestId: reqId, message429: '...' },
      );
      expect(response!.headers.get('Retry-After')).toBe('60');
      expect((await response!.json()).retryAfter).toBe(60);
    },
  );

  it('emits one metric and exposes the typed blocked scope', async () => {
    const response = rateLimitErrorResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfter: 42,
        reason: 'limit-exceeded',
        rateLimitMetric: {
          stage: 'dev',
          routeOperation: 'signature',
          kind: 'wallet',
        },
      },
      { requestId: reqId, message429: '...' },
    );
    expect(response!.headers.get('X-RateLimit-Scope')).toBe('wallet');
    expect((await response!.json()).requestId).toBe(reqId);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      {
        stage: 'dev',
        routeOperation: 'signature',
        kind: 'wallet',
      },
      reqId,
    );
  });

  it('emits the distinct store-unavailable impact metric', () => {
    rateLimitErrorResponse(
      {
        allowed: false,
        remaining: 0,
        retryAfter: 60,
        reason: 'store-unavailable',
        rateLimitMetric: {
          stage: 'production',
          routeOperation: 'weather',
          kind: 'ip',
        },
      },
      { requestId: reqId, message429: '...' },
    );
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      {
        stage: 'production',
        routeOperation: 'weather',
        kind: 'ip',
      },
      reqId,
    );
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
  });
});
