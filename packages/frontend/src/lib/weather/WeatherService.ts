import type { WeatherColorIndex } from '@/config/gpsConfig';
import { WeatherServiceCircuitBreaker } from './CircuitBreaker';
import {
  coerceMintColorIndex,
  isMintColorIndex,
  mapWmoToConditionId,
  type MintColorIndex,
} from './weatherCodes';

type WeatherSource = 'api' | 'cache' | 'seasonal_default';

interface WeatherResult {
  weather: MintColorIndex;
  source: WeatherSource;
}

export class WeatherService {
  private circuitBreaker = new WeatherServiceCircuitBreaker();

  async getWeatherWithFallback(
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ): Promise<WeatherResult> {
    try {
      const weather = await this.circuitBreaker.callWeatherService(lat, lon, signal);
      return this.finalize(weather, 'api');
    } catch {
      console.warn('[weather] Fallback activated', {
        reason: 'primary_service_failed',
      });
    }

    try {
      const cachedWeather = await this.getCachedWeatherForLocation(lat, lon);
      if (cachedWeather !== null) {
        return this.finalize(cachedWeather, 'cache');
      }
    } catch {
      console.warn('[weather] Fallback activated', {
        reason: 'cache_lookup_failed',
      });
    }

    return this.finalize(this.getSeasonalDefault(lat, new Date()), 'seasonal_default');
  }

  /**
   * Single choke point for every fallback branch: guarantees the returned weather
   * is always a valid MintColorIndex (0..13). With all three producers now typed,
   * an out-of-range value should be impossible; if one ever appears it is coerced
   * to the safe residual (Cloudy) and logged ONCE with a dedicated, PII-free event
   * (no coordinates / wallet / raw error).
   */
  private finalize(raw: unknown, source: WeatherSource): WeatherResult {
    const weather = coerceMintColorIndex(raw);
    if (!isMintColorIndex(raw)) {
      console.error('[weather] colorIndex out of range; coerced to safe residual', {
        source,
        fallback: weather,
      });
    }
    return { weather, source };
  }

  private async getCachedWeatherForLocation(
    lat: number,
    lon: number,
  ): Promise<WeatherColorIndex | null> {
    try {
      const { cache, keyFor } = await import('../weather');
      const key = keyFor(lat, lon);
      const cached = cache.get(key);

      if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
        // Map the raw WMO code exactly like the primary path (CircuitBreaker).
        // Returning the raw code here was the stale-cache defect.
        return mapWmoToConditionId(cached.wmoCode);
      }
      return null;
    } catch {
      return null;
    }
  }

  private getSeasonalDefault(lat: number, date: Date): MintColorIndex {
    const month = date.getMonth();
    const isNorthernHemisphere = lat > 0;

    if (isNorthernHemisphere) {
      if (month >= 11 || month <= 1) return 13;
      if (month >= 5 && month <= 7) return 1;
      return 2;
    } else {
      if (month >= 5 && month <= 7) return 13;
      if (month >= 11 || month <= 1) return 1;
      return 2;
    }
  }
}
