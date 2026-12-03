import type { WeatherColorIndex } from '@/config/gpsConfig';
import { WeatherServiceUnavailableError } from '../errors/WeatherAPIError';
import { mapWmoToConditionId } from './weatherCodes';

export class WeatherServiceCircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private readonly maxFailures = 3;
  private readonly timeout = 60000; // 60 seconds

  async callWeatherService(
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ): Promise<WeatherColorIndex> {
    if (this.isCircuitOpen()) {
      throw new WeatherServiceUnavailableError('Weather service temporarily unavailable');
    }

    try {
      // `../weather` is `server-only`; keep it a dynamic import. The pure mapper
      // lives in `./weatherCodes` so it can be imported statically here and in tests.
      const { fetchOpenMeteoCode } = await import('../weather');
      const openMeteoCode = await fetchOpenMeteoCode(lat, lon, signal);
      this.onSuccess();
      return mapWmoToConditionId(openMeteoCode);
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private isCircuitOpen(): boolean {
    return this.failures >= this.maxFailures && Date.now() - this.lastFailureTime < this.timeout;
  }

  private onSuccess(): void {
    this.failures = 0;
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
  }
}
