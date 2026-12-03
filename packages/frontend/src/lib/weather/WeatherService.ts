import { WeatherServiceCircuitBreaker } from './CircuitBreaker';
import { FALLBACK_COLOR_INDEX } from '@/lib/weatherTokens';
import { coerceMintColorIndex, isMintColorIndex, type MintColorIndex } from './weatherCodes';

/** `seasonal_default` = the weather could not be fetched (the name predates the rule: 13, not a season's guess). */
type WeatherSource = 'api' | 'seasonal_default';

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

    // Nothing observed: FALLBACK_COLOR_INDEX (13, "no weather"). It used to be a guess by
    // season (1 in summer, 2 in spring / autumn), which was then minted — and, in the V2
    // metadata, named ("Mainly Clear") — as if that sky had been observed. The source label
    // keeps its historical wire value. /api/weather shows it (a grey smoke); /api/signature
    // refuses the mint on it rather than sign it.
    //
    // There is no older answer to fall back on. A stale entry for the same ~2 km cell (up to
    // 30 min) used to be served here: it hit only when the server instance happened to hold
    // one, it once leaked raw WMO codes unnoticed, and it is not this mint's sky (removed
    // 2026-11-18). A fresh (5 min) entry is still served, before the breaker is consulted
    // (CircuitBreaker.callWeatherService).
    //
    // "Could not be fetched" includes the caller's signal ending the lookup: a connection that
    // does not answer is joined by new ones (openMeteoFetch.ts), but nothing ends the lookup
    // except the caller's signal, and the breaker counts a lookup ended that
    // way as an Open-Meteo failure. /api/signature only starts this lookup with a few seconds
    // to spare (its MIN_LOOKUP_MS), so for a mint that count is fair. /api/weather (display
    // only, nothing is signed) has no such check.
    return this.finalize(FALLBACK_COLOR_INDEX, 'seasonal_default');
  }

  /** How much longer the Open-Meteo breaker stays open (0 when closed). */
  breakerOpenForMs(): number {
    return this.circuitBreaker.openForMs();
  }

  /** How long a lookup for this point would answer 13 at once (0 if it may get the weather). */
  unavailableForMs(lat: number, lon: number): Promise<number> {
    return this.circuitBreaker.unavailableForMs(lat, lon);
  }

  /**
   * Single choke point for both results: guarantees the returned weather is always a valid
   * MintColorIndex (0..13). With both producers typed, an out-of-range value should be
   * impossible; if one ever appears it is coerced to the safe residual (Partly Cloudy) and
   * logged ONCE with a dedicated, PII-free event (no coordinates / wallet / raw error).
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
}
