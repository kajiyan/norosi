/**
 * @jest-environment node
 *
 * Integration tests for /api/auth/logout (PR1B-AUTH-B1).
 *
 * Coverage:
 *  - success clears the norosi_auth cookie (maxAge 0) with Cache-Control: no-store
 *  - over-limit (429) STILL clears the cookie (logout must always succeed) + no-store
 *
 * Mock boundary mirrors the other auth route tests: the store is mocked one level
 * below checkRateLimit so the real fail-closed wrapper runs.
 */

import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  readJson,
} from '@/test-utils/apiRoute';

const mockStoreCheck = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));
jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));
jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

// Route is required AFTER the mock consts above so the jest.mock factory can
// reference them (TDZ) — kept on one line so the disable covers the require.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const logoutRoute = require('@/app/api/auth/logout/route');
const { POST } = logoutRoute as typeof import('@/app/api/auth/logout/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockStoreCheck.mockReset();
  mockEmitSharedStoreFailure.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

const buildLogoutRequest = () =>
  buildJsonRequest('POST', 'http://localhost/api/auth/logout', undefined, {
    cookies: { norosi_auth: 'jwt-token' },
  });

describe('POST /api/auth/logout', () => {
  it('L1: success clears the auth cookie (maxAge 0) with no-store', async () => {
    const res = await POST(buildLogoutRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');

    const cookie = res.cookies.get('norosi_auth');
    expect(cookie?.value).toBe('');
    expect(cookie?.maxAge).toBe(0);
  });

  it('L2: over-limit (429) STILL clears the cookie + no-store', async () => {
    mockStoreCheck.mockResolvedValue(OVER_LIMIT_STORE);

    const res = await POST(buildLogoutRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'auth-logout', kind: 'ip' },
      body.requestId,
    );
    // Logout must always succeed at clearing the session, even when rate-limited.
    const cookie = res.cookies.get('norosi_auth');
    expect(cookie?.value).toBe('');
    expect(cookie?.maxAge).toBe(0);
  });

  it('L3: store-unavailable 503 also clears the cookie and emits correlated impact', async () => {
    const storeError = new Error('sensitive upstash URL');
    mockStoreCheck.mockRejectedValueOnce(storeError);

    const res = await POST(buildLogoutRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', storeError);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'auth-logout', kind: 'ip' },
      body.requestId,
    );
    const cookie = res.cookies.get('norosi_auth');
    expect(cookie?.value).toBe('');
    expect(cookie?.maxAge).toBe(0);
  });
});
