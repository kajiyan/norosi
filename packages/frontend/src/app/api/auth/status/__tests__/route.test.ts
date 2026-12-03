/**
 * @jest-environment node
 *
 * Integration tests for /api/auth/status (PR1B-AUTH-B1).
 *
 * Coverage:
 *  - closed schema { authenticated, address?, expiresAt?, serverTime, requestId, authReason? }
 *  - authReason classification: no_session (no cookie) / expired / invalid
 *  - Cache-Control: no-store on EVERY response (200 / 429 / 503 / 500)
 *  - blocked/error responses do NOT report "unauthenticated"
 *  - 429/503 route-impact telemetry carries the response requestId
 *
 * Mock boundary mirrors the verify route test: the rate-limit store is mocked one
 * level below checkRateLimit (so the real fail-closed wrapper runs), and verifyJWT
 * is mocked because JWT crypto is not the subject here.
 */

import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  readJson,
} from '@/test-utils/apiRoute';

const mockStoreCheck = jest.fn();
const mockVerifyJWT = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

jest.mock('@/lib/auth', () => ({
  verifyJWT: (...args: unknown[]) => mockVerifyJWT(...args),
}));

jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

// Route is required AFTER the mock consts above so the jest.mock factories can
// reference them (TDZ) — kept on one line so the disable covers the require.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const statusRoute = require('@/app/api/auth/status/route');
const { GET } = statusRoute as typeof import('@/app/api/auth/status/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockStoreCheck.mockReset();
  mockVerifyJWT.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

const buildStatusRequest = (cookies?: Record<string, string>) =>
  buildJsonRequest('GET', 'http://localhost/api/auth/status', undefined, { cookies });

describe('GET /api/auth/status', () => {
  it('S1: no cookie → authenticated:false, authReason:no_session, no-store, closed schema', async () => {
    const res = await GET(buildStatusRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body.authenticated).toBe(false);
    expect(body.authReason).toBe('no_session');
    expect(typeof body.serverTime).toBe('number');
    expect(typeof body.requestId).toBe('string');
    expect(body.address).toBeUndefined();
    expect(body.expiresAt).toBeUndefined();
    expect(mockVerifyJWT).not.toHaveBeenCalled();
  });

  it('S2: valid JWT → authenticated:true with address + expiresAt + serverTime, no-store', async () => {
    const expiresAt = Date.now() + 3_600_000;
    mockVerifyJWT.mockResolvedValue({ valid: true, address: '0xabc', expiresAt });

    const res = await GET(buildStatusRequest({ norosi_auth: 'jwt-token' }));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.authenticated).toBe(true);
    expect(body.address).toBe('0xabc');
    expect(body.expiresAt).toBe(expiresAt);
    expect(typeof body.serverTime).toBe('number');
    expect(typeof body.requestId).toBe('string');
    expect(body.authReason).toBeUndefined();
    expect(mockVerifyJWT).toHaveBeenCalledWith('jwt-token');
  });

  it('S3: expired JWT → authenticated:false, authReason:expired, no-store', async () => {
    mockVerifyJWT.mockResolvedValue({ valid: false, reason: 'expired' });

    const res = await GET(buildStatusRequest({ norosi_auth: 'expired-token' }));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.authenticated).toBe(false);
    expect(body.authReason).toBe('expired');
    expect(body.address).toBeUndefined();
  });

  it('S4: malformed JWT → authenticated:false, authReason:invalid, no-store', async () => {
    // verifyJWT's union guarantees a closed reason on the invalid branch.
    mockVerifyJWT.mockResolvedValue({ valid: false, reason: 'invalid' });

    const res = await GET(buildStatusRequest({ norosi_auth: 'garbage' }));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.authenticated).toBe(false);
    expect(body.authReason).toBe('invalid');
  });

  it('S5: 429 over-limit → no-store + Retry-After, and NOT an "unauthenticated" verdict', async () => {
    mockStoreCheck.mockResolvedValue(OVER_LIMIT_STORE);

    const res = await GET(buildStatusRequest({ norosi_auth: 'jwt-token' }));
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    // A rate-limited response must not be interpreted as authenticated:false.
    expect(body.authenticated).toBeUndefined();
    expect(typeof body.requestId).toBe('string');
    expect(mockVerifyJWT).not.toHaveBeenCalled();
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'auth-status', kind: 'ip' },
      body.requestId,
    );
  });

  it('S6: limiter store failure → 503 + correlated route-impact metric', async () => {
    mockStoreCheck.mockRejectedValue(new Error('store unavailable'));

    const res = await GET(buildStatusRequest({ norosi_auth: 'jwt-token' }));
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.authenticated).toBeUndefined();
    expect(mockVerifyJWT).not.toHaveBeenCalled();
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'auth-status', kind: 'ip' },
      body.requestId,
    );
  });

  it('S7: verifyJWT throws → 500 closed error shape with requestId, no-store', async () => {
    mockVerifyJWT.mockRejectedValue(new Error('boom'));

    const res = await GET(buildStatusRequest({ norosi_auth: 'jwt-token' }));
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.error).toBe('STATUS_CHECK_FAILED');
    expect(typeof body.requestId).toBe('string');
    // No auth verdict / no leaked address on the error path.
    expect(body.authenticated).toBeUndefined();
    expect(body.address).toBeUndefined();
  });
});
