import type { WeatherColorIndex } from '@/config/gpsConfig';
import { WeatherServiceUnavailableError } from '../errors/WeatherAPIError';
import { mapWmoToConditionId } from './weatherCodes';

export class WeatherServiceCircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private readonly maxFailures = 3;
  private readonly timeout = 60000; // 60 seconds

  /**
   * A fresh (5-minute) answer for the cell is served whatever the breaker says, and says
   * nothing about Open-Meteo now, so it neither waits on an open breaker nor closes one. The
   * breaker only decides whether Open-Meteo itself is asked.
   */
  async callWeatherService(
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ): Promise<WeatherColorIndex> {
    // `../weather` is `server-only`; keep it a dynamic import. The pure mapper
    // lives in `./weatherCodes` so it can be imported statically here and in tests.
    const { freshOpenMeteoCode, fetchOpenMeteoCode } = await import('../weather');
    const fresh = freshOpenMeteoCode(lat, lon);
    if (fresh !== undefined) return mapWmoToConditionId(fresh);

    if (this.isCircuitOpen()) {
      throw new WeatherServiceUnavailableError('Weather service temporarily unavailable');
    }

    try {
      const openMeteoCode = await fetchOpenMeteoCode(lat, lon, signal);
      this.onSuccess();
      return mapWmoToConditionId(openMeteoCode);
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  /** How long a lookup for this point would fail without asking anyone (0 if it may succeed). */
  async unavailableForMs(lat: number, lon: number): Promise<number> {
    const { freshOpenMeteoCode } = await import('../weather');
    return freshOpenMeteoCode(lat, lon) !== undefined ? 0 : this.openForMs();
  }

  /** How much longer the breaker stays open (0 when it is closed). */
  openForMs(): number {
    if (this.failures < this.maxFailures) return 0;
    return Math.max(0, this.timeout - (Date.now() - this.lastFailureTime));
  }

  private isCircuitOpen(): boolean {
    return this.openForMs() > 0;
  }

  private onSuccess(): void {
    this.failures = 0;
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
  }
}
