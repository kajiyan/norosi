/**
 * @jest-environment node
 *
 * Regression tests for /api/weather rate-limit key namespacing (Issue #210,
 * hardening #3). The weather endpoint previously passed a bare `clientId` to
 * `checkRateLimit`, the only route without an `:ip:` prefix — risking quota
 * collisions with future bare-key routes.
 */

import { buildJsonRequest, readJson } from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';

// Defensive: weather deps are mocked below, but keep the route require safe if
// any transitive module reaches `import 'server-only'`.
jest.mock('server-only', () => ({}));

const mockCheckRateLimit = jest.fn();
const mockGetWeatherWithFallback = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();

jest.mock('@/lib/rateLimit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getClientId: () => '1.2.3.4',
}));

jest.mock('@/lib/weather/WeatherService', () => ({
  WeatherService: jest.fn().mockImplementation(() => ({
    getWeatherWithFallback: mockGetWeatherWithFallback,
  })),
}));
jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/weather/route') as typeof import('@/app/api/weather/route');

function buildWeatherRequest(body: unknown = { latitude: 35.6789, longitude: 139.7654 }) {
  return buildJsonRequest('POST', 'http://localhost/api/weather', body);
}

beforeEach(() => {
  mockCheckRateLimit.mockReset();
  mockGetWeatherWithFallback.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockGetWeatherWithFallback.mockResolvedValue({ weather: 5, source: 'api' });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('POST /api/weather', () => {
  it('rate-limits with a namespaced `weather:ip:` key (Issue #210)', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 9 });

    const res = await POST(buildWeatherRequest());

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('9');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      rateLimitStoreKey('WEATHER_IP', '1.2.3.4'),
      10,
      60000,
    );
  });

  it('returns 429 when over the limit (still using the namespaced key)', async () => {
    mockCheckRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 30,
      reason: 'limit-exceeded',
    });

    const res = await POST(buildWeatherRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      rateLimitStoreKey('WEATHER_IP', '1.2.3.4'),
      10,
      60000,
    );
    expect(mockGetWeatherWithFallback).not.toHaveBeenCalled();
    expect(body.requestId).toEqual(expect.any(String));
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'weather', kind: 'ip' },
      body.requestId,
    );
  });

  // PR1A: the response colorIndex is always a valid MintColorIndex (0..13), even if
  // WeatherService ever yields an out-of-range value.
  it('coerces an out-of-range weather value to the safe residual (2)', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 9 });
    mockGetWeatherWithFallback.mockResolvedValue({ weather: 61, source: 'api' });

    const res = await POST(buildWeatherRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.colorIndex).toBe(2);
    expect(body.colorIndexSource).toBe('api');
  });

  it('marks validation and upstream failure responses no-store', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 8 });

    const invalid = await POST(buildWeatherRequest({ latitude: 999, longitude: 139.7654 }));
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('Cache-Control')).toBe('no-store');

    mockGetWeatherWithFallback.mockRejectedValueOnce(new Error('upstream unavailable'));
    const failed = await POST(buildWeatherRequest());
    expect(failed.status).toBe(500);
    expect(failed.headers.get('Cache-Control')).toBe('no-store');
  });

  it('logs an unexpected failure using only a fixed reason and requestId', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 8 });
    const sensitiveParts = [
      'https://upstream.example/weather?latitude=35.678901&longitude=139.765401',
      'token=DO_NOT_LOG_TOKEN',
    ];
    mockGetWeatherWithFallback.mockRejectedValueOnce(new Error(sensitiveParts.join(' ')));
    const consoleError = jest.mocked(console.error);

    const res = await POST(buildWeatherRequest());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(consoleError).toHaveBeenCalledWith('[/api/weather] Request failed', {
      requestId: body.requestId,
      reason: 'unexpected_error',
    });
    const serializedLog = JSON.stringify(consoleError.mock.calls);
    for (const sensitivePart of sensitiveParts) {
      expect(serializedLog).not.toContain(sensitivePart);
    }
    expect(serializedLog).not.toContain('35.678901');
    expect(serializedLog).not.toContain('139.765401');
    expect(serializedLog).not.toContain('DO_NOT_LOG_TOKEN');
  });
});
