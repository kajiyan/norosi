/**
 * @jest-environment node
 *
 * Placed under `lib/elevation/__tests__/` (not `app/api/elevation/__tests__/`)
 * to dodge the `/src/app/api/` ignore in jest.config.mjs. The route handler
 * itself lives at app/api/elevation/route.ts; we import via the @ alias.
 */
import { NextRequest } from 'next/server';
import { ElevationServiceUnavailableError } from '@/lib/errors/ElevationAPIError';

const upstashGet = jest.fn();
const upstashSet = jest.fn();
jest.mock('@/lib/stores/upstash/upstashClient', () => ({
  getUpstashClient: () => ({ get: upstashGet, set: upstashSet }),
}));

const rawElevationWithFallback = jest.fn();
const rawGSIElevationOnly = jest.fn();
jest.mock('@/lib/elevation/serverFetchers', () => ({
  rawElevationWithFallback: (...args: unknown[]) =>
    (rawElevationWithFallback as (...a: unknown[]) => unknown)(...args),
  rawGSIElevationOnly: (...args: unknown[]) =>
    (rawGSIElevationOnly as (...a: unknown[]) => unknown)(...args),
}));

const rateLimitStoreCheck = jest.fn();
jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({
    check: (...args: unknown[]) => (rateLimitStoreCheck as (...a: unknown[]) => unknown)(...args),
    clear: jest.fn(),
  }),
}));

const getClientId = jest.fn(() => '127.0.0.1');
jest.mock('@/lib/rateLimit', () => ({
  ...jest.requireActual('@/lib/rateLimit'),
  getClientId: (...args: unknown[]) => (getClientId as (...a: unknown[]) => unknown)(...args),
}));

const emitElevationProxyFailure = jest.fn();
jest.mock('@/lib/observability/emfMetrics', () => ({
  emitElevationProxyFailure: (...args: unknown[]) =>
    (emitElevationProxyFailure as (...a: unknown[]) => unknown)(...args),
  emitSharedStoreFailure: jest.fn(),
}));

// Import AFTER mocks so the route picks them up.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GET } = require('@/app/api/elevation/route') as typeof import('@/app/api/elevation/route');

function buildRequest(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/elevation${query}`);
}

const ALLOWED_RATE_LIMIT = { allowed: true, remaining: 29 } as const;

beforeEach(() => {
  upstashGet.mockReset();
  upstashSet.mockReset();
  rawElevationWithFallback.mockReset();
  rawGSIElevationOnly.mockReset();
  rateLimitStoreCheck.mockReset();
  getClientId.mockReset();
  emitElevationProxyFailure.mockReset();
  getClientId.mockReturnValue('127.0.0.1');
  rateLimitStoreCheck.mockResolvedValue(ALLOWED_RATE_LIMIT);
  // Ensure the lazy getElevationCacheClient sees env vars during tests.
  process.env.UPSTASH_REDIS_REST_URL = 'https://test-upstash.example.com';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
});

afterAll(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
});

describe('/api/elevation validation', () => {
  it('returns 400 + no-store when lat is missing', async () => {
    const res = await GET(buildRequest('?lon=139'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.requestId).toBeDefined();
  });

  it('returns 400 when lat is out of range', async () => {
    const res = await GET(buildRequest('?lat=999&lon=139'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects partially numeric lat (parseFloat would have accepted "35abc" as 35)', async () => {
    const res = await GET(buildRequest('?lat=35abc&lon=139.74'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects empty-string lat (Number("") would have been 0)', async () => {
    const res = await GET(buildRequest('?lat=&lon=139.74'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 400 on invalid mode', async () => {
    const res = await GET(buildRequest('?lat=35.66&lon=139.74&mode=bogus'));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('defaults mode to "default" when omitted', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(200);
    expect(rawElevationWithFallback).toHaveBeenCalledTimes(1);
    expect(rawGSIElevationOnly).not.toHaveBeenCalled();
  });
});

describe('/api/elevation rate-limit', () => {
  it('returns 429 + no-store when rate-limited', async () => {
    rateLimitStoreCheck.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 30,
      reason: 'limit-exceeded',
    });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('30');
  });

  it('returns 503 when the rate-limit store itself is unavailable', async () => {
    rateLimitStoreCheck.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 60,
      reason: 'store-unavailable',
    });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('fails closed before cache or upstream work when store metadata exceeds the policy max', async () => {
    rateLimitStoreCheck.mockResolvedValue({
      allowed: true,
      remaining: 30,
    });

    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(upstashGet).not.toHaveBeenCalled();
    expect(rawElevationWithFallback).not.toHaveBeenCalled();
    expect(rawGSIElevationOnly).not.toHaveBeenCalled();
  });
});

describe('/api/elevation L2 cache', () => {
  it('returns cached:true on cache hit without invoking fetchers', async () => {
    upstashGet.mockResolvedValueOnce({ elevation: 33, source: 'gsi' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ elevation: 33, source: 'gsi', cached: true });
    expect(body.requestId).toBeUndefined();
    expect(body.timestamp).toBeUndefined();
    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800',
    );
    // Codex PR #124 review: X-RateLimit-Remaining must NOT be on a CDN-cacheable
    // response — otherwise the first caller's quota leaks to every later cache hit.
    expect(res.headers.get('X-RateLimit-Remaining')).toBeNull();
    expect(res.headers.get('X-RateLimit-Scope')).toBeNull();
    expect(rawElevationWithFallback).not.toHaveBeenCalled();
  });

  it('fetches at cell-center coords, not the request lat/lon', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });
    await GET(buildRequest('?lat=35.658123&lon=139.745678'));
    // Cell-center coords differ from the request precise coords by some delta.
    const [calledLat, calledLon] = rawElevationWithFallback.mock.calls[0];
    expect(calledLat).not.toBe(35.658123);
    expect(calledLon).not.toBe(139.745678);
    expect(Math.abs(calledLat - 35.658123)).toBeLessThan(0.001);
    expect(Math.abs(calledLon - 139.745678)).toBeLessThan(0.001);
  });

  it('writes cache with r11 key prefix and 30d TTL', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });
    await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(upstashSet).toHaveBeenCalledTimes(1);
    const [key, value, opts] = upstashSet.mock.calls[0];
    expect(key).toMatch(/^norosi:elev:r11:[a-f0-9]+:default$/);
    expect(value).toEqual({ elevation: 42, source: 'gsi' });
    expect(opts).toEqual({ ex: 30 * 86400 });
  });

  it('fails open when cache GET throws', async () => {
    upstashGet.mockRejectedValueOnce(new Error('upstash unreachable'));
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'open-meteo' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(200);
  });

  it('still returns 200 when cache SET throws', async () => {
    upstashGet.mockResolvedValueOnce(null);
    upstashSet.mockRejectedValueOnce(new Error('upstash unreachable'));
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.elevation).toBe(42);
  });

  it('skips L2 entirely when Upstash env is unset (local dev)', async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74'));
    expect(res.status).toBe(200);
    expect(upstashGet).not.toHaveBeenCalled();
    expect(upstashSet).not.toHaveBeenCalled();
  });
});

describe('/api/elevation default mode happy paths', () => {
  it('returns gsi source + cached:false + cdn-cache header', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockResolvedValueOnce({ elevation: 25, source: 'gsi' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74&mode=default'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800',
    );
    // Codex PR #124 review: same invariant as the cache-hit case — no per-caller
    // quota header on responses CloudFront is allowed to cache.
    expect(res.headers.get('X-RateLimit-Remaining')).toBeNull();
    expect(res.headers.get('X-RateLimit-Scope')).toBeNull();
    const body = await res.json();
    expect(body).toEqual({ elevation: 25, source: 'gsi', cached: false });
  });

  it('keeps X-RateLimit-Remaining on the non-cacheable AR fallback', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawGSIElevationOnly.mockResolvedValueOnce({ elevation: 1.6, source: 'default' });
    rateLimitStoreCheck.mockResolvedValue({ allowed: true, remaining: 17 });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74&mode=ar'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // Header is meaningful here because the response is no-store: CDN cannot
    // replay this caller's quota to another caller.
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('17');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
  });
});

describe('/api/elevation AR mode', () => {
  it('returns 1.6m default + no-store + does NOT cache when GSI fails', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawGSIElevationOnly.mockResolvedValueOnce({ elevation: 1.6, source: 'default' });
    const res = await GET(buildRequest('?lat=35.66&lon=139.74&mode=ar'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({ elevation: 1.6, source: 'default', cached: false });
    expect(upstashSet).not.toHaveBeenCalled();
  });

  it('caches AR mode when GSI succeeds (source !== default)', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawGSIElevationOnly.mockResolvedValueOnce({ elevation: 33, source: 'gsi' });
    await GET(buildRequest('?lat=35.66&lon=139.74&mode=ar'));
    expect(upstashSet).toHaveBeenCalledTimes(1);
    const [key] = upstashSet.mock.calls[0];
    expect(key).toMatch(/:ar$/);
  });
});

describe('/api/elevation default mode all sources fail', () => {
  it('returns 503 with no-store and emits EMF metric', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockRejectedValueOnce(
      new ElevationServiceUnavailableError('both sources down'),
    );
    const res = await GET(buildRequest('?lat=35.66&lon=139.74&mode=default'));
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.requestId).toBeDefined();
    expect(body.timestamp).toBeDefined();

    expect(emitElevationProxyFailure).toHaveBeenCalledTimes(1);
    const [emittedMode, emittedError] = emitElevationProxyFailure.mock.calls[0];
    expect(emittedMode).toBe('default');
    expect(emittedError).toBeInstanceOf(ElevationServiceUnavailableError);
  });

  it('EMF payload does NOT include h3r11 cell id (privacy)', async () => {
    upstashGet.mockResolvedValueOnce(null);
    rawElevationWithFallback.mockRejectedValueOnce(new Error('boom'));
    await GET(buildRequest('?lat=35.66&lon=139.74&mode=default'));
    const args = emitElevationProxyFailure.mock.calls[0];
    // Signature is (mode, error). Anything else is the regression we are
    // guarding against (h3r11 must not be passed in to the EMF call).
    expect(args).toHaveLength(2);
    expect(typeof args[0]).toBe('string');
  });
});
