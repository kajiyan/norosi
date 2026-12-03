import { ElevationServiceCircuitBreaker, ElevationApiSource } from './CircuitBreaker';
import { validateElevationData } from '@/lib/validation/elevationValidator';

interface ElevationResult {
  elevation: number;
  source: ElevationApiSource;
}

export class ElevationService {
  private circuitBreaker = new ElevationServiceCircuitBreaker();

  /**
   * The elevation of this point, or null when it could not be fetched. There is no stand-in
   * value: the only caller, /api/signature, refuses the mint without one, and a 0 m that looks
   * like an answer is what a forgotten check would sign for good.
   */
  async getElevationWithFallback(
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ): Promise<ElevationResult | null> {
    try {
      const result = await this.circuitBreaker.callElevationService(lat, lon, signal);
      const validationResult = validateElevationData(result.elevation);

      if (validationResult.warnings.length > 0) {
        console.warn('Elevation validation warnings:', validationResult.warnings);
      }

      return { elevation: validationResult.sanitized, source: result.source };
    } catch (error) {
      console.warn('Primary elevation service failed:', (error as Error).message);
      return null;
    }
  }

  /** How much longer the Open-Meteo breaker stays open (0 when closed). */
  breakerOpenForMs(): number {
    return this.circuitBreaker.openForMs();
  }
}
