import { ElevationServiceUnavailableError } from '../errors/ElevationServiceUnavailableError';

export type ElevationApiSource = 'gsi' | 'open-meteo';

export interface CircuitBreakerElevationResult {
  elevation: number;
  source: ElevationApiSource;
}

/**
 * The least time a lookup must have had before being cut short counts as the service's failure.
 * /api/signature starts its lookups only with this much of its budget left; here, GSI is asked
 * first and may use most of it, so the elevation breaker checks Open-Meteo's own time.
 */
export const MIN_LOOKUP_MS = 3_000;

export class ElevationServiceCircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private readonly maxFailures = 3;
  private readonly timeout = 60000; // 60 seconds

  /**
   * GSI (国土地理院) first — the accurate source in Japan — then Open-Meteo. Only the Open-Meteo
   * call is behind the breaker: GSI answers "-----" for the sea and abroad, and when the breaker
   * wrapped both, Open-Meteo failing for such points kept land points in Japan from asking GSI.
   */
  async callElevationService(
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ): Promise<CircuitBreakerElevationResult> {
    const { fetchGSIElevation, fetchOpenMeteoElevation } = await import('./index');

    try {
      return { elevation: await fetchGSIElevation(lat, lon, signal), source: 'gsi' };
    } catch (gsiError) {
      console.warn(
        '[Elevation] GSI API failed, falling back to Open-Meteo:',
        (gsiError as Error).message,
      );
    }

    // The caller gave up while GSI was asked: Open-Meteo was not tried and is not to blame.
    if (signal?.aborted) throw signal.reason;
    if (this.isCircuitOpen()) {
      throw new ElevationServiceUnavailableError('Elevation service temporarily unavailable');
    }

    const startedAt = Date.now();
    try {
      const elevation = await fetchOpenMeteoElevation(lat, lon, signal);
      this.onSuccess();
      return { elevation, source: 'open-meteo' };
    } catch (error) {
      console.error('[Elevation] Open-Meteo API also failed:', (error as Error).message);
      // A hung Open-Meteo is only ever ended by the caller, so that still counts — unless the
      // caller ended it before it had a fair try (the time went to GSI).
      if (!(signal?.aborted && Date.now() - startedAt < MIN_LOOKUP_MS)) this.onFailure();
      throw error;
    }
  }

  /**
   * How much longer the breaker stays open (0 when it is closed). Only Open-Meteo's answers move
   * it: a GSI answer says nothing about Open-Meteo. After the 60 s the next Open-Meteo call is a
   * trial — a success closes the breaker, a failure opens it for another 60 s at once.
   */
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
