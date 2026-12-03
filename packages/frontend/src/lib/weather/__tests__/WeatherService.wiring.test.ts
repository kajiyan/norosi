/**
 * @jest-environment node
 *
 * Full-wiring test: exercises the REAL `weather.ts` (fetch + 5-min cache) + the REAL
 * `CircuitBreaker` + `WeatherService` together, mocking only global `fetch` and the
 * system clock. Complements `WeatherService.integration.test.ts` (which mocks those
 * modules):
 *
 *   Open-Meteo JSON → toWmoCode → cache write (wmoCode) → CircuitBreaker → mapWmoToConditionId
 *
 * A raw WMO code is MAPPED on every path, the 5-min cached answer included. Once that answer
 * is older than 5 minutes, a failed lookup records no weather: nothing older is served.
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

  it('serves a fresh (5 min) answer for the same cell mapped, without asking again', async () => {
    const service = new WeatherService();

    // Real fetch returns raw WMO 61: mapped to 5, and the RAW 61 is cached.
    fetchMock.mockResolvedValueOnce(okResponse(61));
    expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({ weather: 5, source: 'api' });
    expect(cache.size).toBe(1);

    // 4 minutes later, a point about 400 m away (same 0.02° cell).
    jest.setSystemTime(Date.now() + 4 * 60 * 1000);
    expect(await service.getWeatherWithFallback(LAT + 0.004, LON)).toEqual({
      weather: 5,
      source: 'api',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('drops an answer once it is 5 minutes old, even for a cell nobody asks about again', async () => {
    const service = new WeatherService();
    fetchMock.mockResolvedValue(okResponse(61));

    await service.getWeatherWithFallback(LAT, LON);
    expect(cache.size).toBe(1);

    // 6 minutes later, a lookup far away (another cell) clears the old entry.
    jest.setSystemTime(Date.now() + 6 * 60 * 1000);
    await service.getWeatherWithFallback(LAT + 1, LON + 1);
    expect(cache.size).toBe(1);
  });

  it('records no weather once the answer is over 5 minutes old and the lookup fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation();
    const service = new WeatherService();

    fetchMock.mockResolvedValueOnce(okResponse(61));
    expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({ weather: 5, source: 'api' });

    // 6 minutes later every connection fails: the 6-minute-old answer is not served.
    jest.setSystemTime(Date.now() + 6 * 60 * 1000);
    fetchMock.mockRejectedValue(new Error('network down'));
    expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({
      weather: 13,
      source: 'seasonal_default',
    });
    // 1 + the three connections of the failed lookup.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  describe('while the breaker is open (3 failed lookups)', () => {
    async function openTheBreaker(service: WeatherService) {
      fetchMock.mockRejectedValue(new Error('network down'));
      for (let i = 1; i <= 3; i++) {
        expect(await service.getWeatherWithFallback(LAT + i, LON + i)).toEqual({
          weather: 13,
          source: 'seasonal_default',
        });
      }
      expect(service.breakerOpenForMs()).toBe(60_000);
    }

    it('still serves a fresh answer for a cell, and that does not close the breaker', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      const service = new WeatherService();
      fetchMock.mockResolvedValueOnce(okResponse(61));
      await service.getWeatherWithFallback(LAT, LON);
      await openTheBreaker(service);
      const calls = fetchMock.mock.calls.length;

      expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({ weather: 5, source: 'api' });
      expect(fetchMock).toHaveBeenCalledTimes(calls);
      expect(service.breakerOpenForMs()).toBe(60_000);
      expect(await service.unavailableForMs(LAT, LON)).toBe(0);
    });

    it('after its 60 s, a fresh answer served does not reset the count: one failure reopens it', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      const service = new WeatherService();
      fetchMock.mockResolvedValueOnce(okResponse(61));
      await service.getWeatherWithFallback(LAT, LON);
      await openTheBreaker(service);

      jest.setSystemTime(Date.now() + 60_000);
      expect(service.breakerOpenForMs()).toBe(0);
      expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({ weather: 5, source: 'api' });
      // The trial: one Open-Meteo failure, and it is open for another 60 s at once.
      expect(await service.getWeatherWithFallback(LAT + 5, LON + 5)).toEqual({
        weather: 13,
        source: 'seasonal_default',
      });
      expect(service.breakerOpenForMs()).toBe(60_000);
      expect(await service.unavailableForMs(LAT + 5, LON + 5)).toBe(60_000);
    });

    it('answers 13 at once for a cell with no fresh answer, without asking Open-Meteo', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      const service = new WeatherService();
      await openTheBreaker(service);
      const calls = fetchMock.mock.calls.length;

      expect(await service.unavailableForMs(LAT, LON)).toBe(60_000);
      expect(await service.getWeatherWithFallback(LAT, LON)).toEqual({
        weather: 13,
        source: 'seasonal_default',
      });
      expect(fetchMock).toHaveBeenCalledTimes(calls);
    });
  });

  it("ends a hung lookup when the caller's signal ends (nothing else ends it)", async () => {
    jest.spyOn(console, 'warn').mockImplementation();
    const service = new WeatherService();
    // Every connection hangs until its signal ends (open-meteo#2329).
    fetchMock.mockImplementation(
      (_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
        }),
    );
    const caller = new AbortController();
    let settled = false;
    const result = service
      .getWeatherWithFallback(LAT, LON, caller.signal)
      .finally(() => (settled = true));

    await jest.advanceTimersByTimeAsync(60_000); // three connections, all hanging
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(settled).toBe(false);

    caller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await expect(result).resolves.toEqual({ weather: 13, source: 'seasonal_default' });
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
