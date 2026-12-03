/**
 * @jest-environment node
 *
 * Full-wiring test: exercises the REAL `weather.ts` (fetch + cache) + the REAL
 * `CircuitBreaker` + `WeatherService` together, mocking only global `fetch` and the
 * system clock. Complements `WeatherService.integration.test.ts` (which mocks those
 * modules) by pinning the stale-cache defect at the WIRING level:
 *
 *   Open-Meteo JSON → toWmoCode → cache write (wmoCode) → CircuitBreaker →
 *   mapWmoToConditionId → 5-min primary TTL expiry → fetch fail → 30-min stale cache
 *
 * A raw WMO code cached by the primary path must be MAPPED (never leaked raw) when
 * served from the stale fallback.
 */

// `weather.ts` begins with `import 'server-only'`, which throws outside an RSC bundle.
jest.mock('server-only', () => ({}));

import { WeatherService } from '../WeatherService';
import { cache } from '../../weather';

function okResponse(weatherCode: unknown): Response {
  return {
    ok: true,
    json: async () => ({ current: { weather_code: weatherCode } }),
  } as unknown as Response;
}

describe('WeatherService full-wiring (real weather.ts + CircuitBreaker)', () => {
  const LAT = 35.19;
  const LON = 136.9;
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-24T08:00:00Z'));
    cache.clear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('maps a raw cached WMO code on the stale-cache fallback (61 -> 5 through the real chain)', async () => {
    const service = new WeatherService();

    // 1) First call: real fetch returns raw WMO 61. Primary path maps it to 5 and
    //    caches the RAW 61.
    fetchMock.mockResolvedValueOnce(okResponse(61));
    const first = await service.getWeatherWithFallback(LAT, LON);
    expect(first).toEqual({ weather: 5, source: 'api' });
    expect(cache.size).toBe(1);

    // 2) Advance past the 5-min primary TTL but within the 30-min stale window.
    jest.setSystemTime(Date.now() + 6 * 60 * 1000);

    // 3) Next fetch fails → circuit breaker records a failure and rethrows → fallback
    //    to the stale cache, which holds the RAW 61.
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    const second = await service.getWeatherWithFallback(LAT, LON);

    // The stale cache value MUST be mapped to 5, never leaked as the raw 61.
    expect(second).toEqual({ weather: 5, source: 'cache' });
  });

  it.each([
    ['a string', 'sunny'],
    ['a float', 12.5],
    ['a missing value', undefined],
  ])(
    'does not cache an invalid weather_code (%s) and falls back to seasonal default',
    async (_label, bad) => {
      const service = new WeatherService();
      fetchMock.mockResolvedValue(okResponse(bad));

      const result = await service.getWeatherWithFallback(LAT, LON);

      // toWmoCode rejects the boundary value → nothing is cached → seasonal default,
      // which is always a valid MintColorIndex (0..13).
      expect(result.source).toBe('seasonal_default');
      expect(result.weather).toBeGreaterThanOrEqual(0);
      expect(result.weather).toBeLessThanOrEqual(13);
      expect(cache.size).toBe(0);
    },
  );
});
