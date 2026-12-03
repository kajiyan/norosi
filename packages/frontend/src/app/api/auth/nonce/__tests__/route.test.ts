/**
 * @jest-environment node
 *
 * Integration tests for /api/auth/nonce (Issue #116, N1-N8).
 *
 * Mock boundary:
 *   - `@/lib/stores.getRateLimitStore()` is mocked so its `check` method
 *     can be driven via mockResolvedValueOnce / mockRejectedValueOnce.
 *   - `@/lib/rateLimit.checkRateLimit` runs as the REAL fail-closed wrapper
 *     (catches store throws, calls emitSharedStoreFailure, returns the
 *     'store-unavailable' result consumed by rateLimitErrorResponse).
 *   - `@/lib/auth.generateNonce` is mocked so we can drive the throw path.
 *   - `@/lib/observability/emfMetrics.emitSharedStoreFailure` is spied so
 *     503 paths can assert it fires exactly once.
 *
 * The N9 factory-throw smoke test lives in a sibling file
 * (route.factory-throw.test.ts) because it needs `getRateLimitStore`
 * itself to throw, which conflicts with this file's top-level mock.
 */

import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  expectRateLimitHeaders,
  readJson,
} from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';

const mockStoreCheck = jest.fn();
const mockGenerateNonce = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

jest.mock('@/lib/auth', () => ({
  generateNonce: (...args: unknown[]) => mockGenerateNonce(...args),
}));

jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

const { GET } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/app/api/auth/nonce/route') as typeof import('@/app/api/auth/nonce/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockStoreCheck.mockReset();
  mockGenerateNonce.mockReset();
  mockEmitSharedStoreFailure.mockReset();
  mockEmitRateLimitBlocked.mockReset();
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

function request() {
  return buildJsonRequest('GET', 'http://localhost/api/auth/nonce');
}

describe('GET /api/auth/nonce', () => {
  it('N1: returns 200 + nonce + Cache-Control no-store; body has no requestId', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockGenerateNonce.mockReturnValue('abc');

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body).toEqual({
      nonce: 'abc',
      timestamp: expect.any(String),
    });
    expect(body.requestId).toBeUndefined();
    expect(typeof body.timestamp).toBe('string');
  });

  it('N2: returns 429 + Retry-After + no-store on over-limit', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(body).toEqual(
      expect.objectContaining({
        error: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
        retryAfter: 42,
        timestamp: expect.any(String),
      }),
    );
  });

  it('N3: 429 body/header and metric share one requestId', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expect(body.requestId).toEqual(expect.any(String));
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'auth-nonce', kind: 'ip' },
      body.requestId,
    );
  });

  it('N4: returns 503 via fail-closed wrapper when store check rejects', async () => {
    mockStoreCheck.mockRejectedValueOnce(new Error('redis down'));

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(body).toEqual(
      expect.objectContaining({
        error: 'SERVICE_UNAVAILABLE',
        message: expect.any(String),
        retryAfter: 60,
        timestamp: expect.any(String),
      }),
    );
  });

  it('N5: 503 body/header and route-impact metric share one requestId', async () => {
    mockStoreCheck.mockRejectedValueOnce(new Error('redis down'));

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(body.requestId).toEqual(expect.any(String));
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'auth-nonce', kind: 'ip' },
      body.requestId,
    );
  });

  it('N6: 503 invokes emitSharedStoreFailure("rate-limit-check", error) exactly once', async () => {
    const storeError = new Error('redis down');
    mockStoreCheck.mockRejectedValueOnce(storeError);

    await GET(request());

    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', storeError);
  });

  it('N7: returns 500 + Cache-Control no-store when generateNonce throws', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockGenerateNonce.mockImplementation(() => {
      throw new Error('generate boom');
    });
    // Silence the route's console.error so the test output stays clean.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await GET(request());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'NONCE_GENERATION_FAILED',
        message: expect.any(String),
        timestamp: expect.any(String),
      }),
    );
  });

  it('N8: bucket key is the hashed nonce:<ip> bucket with limit=10, windowMs=60000', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockGenerateNonce.mockReturnValue('abc');

    await GET(request());

    expect(mockStoreCheck).toHaveBeenCalledTimes(1);
    expect(mockStoreCheck).toHaveBeenCalledWith(
      rateLimitStoreKey('AUTH_NONCE_IP', '127.0.0.1'),
      10,
      60000,
    );
  });
});
