import 'server-only';
import { ElevationServiceUnavailableError } from '@/lib/errors/ElevationAPIError';

/**
 * Raw, uncached elevation fetchers for the /api/elevation proxy route.
 *
 * Unlike the wrappers in ./index.ts, these do NOT touch the in-process
 * `elevationCache` (0.02° / ~2.2km key). The proxy route owns its own H3 r11
 * Upstash cache; mixing the two would surface stale or coarsely-bucketed
 * values across cell boundaries. See plan v3 fix #2.
 *
 * Server-only — must not be reachable from the browser bundle.
 */

const DEFAULT_CAMERA_HEIGHT = 1.6;

/**
 * Per-upstream timeout budgets. Each elevation attempt gets a FRESH signal
 * derived from these — sharing a signal between GSI and the Open-Meteo
 * fallback would propagate GSI's timeout abort into the fallback's fetch,
 * making slow/blackholed GSI return 503 even if Open-Meteo is healthy
 * (Codex PR #124 review on commit 2373dcb).
 *
 * GSI 5 s + Open-Meteo 5 s = 10 s default-mode upper bound — same total as
 * the previous route-level setTimeout, just allocated correctly.
 *
 * AR mode has no fallback, so it can use a slightly longer single-attempt
 * budget without changing the user-visible 10 s ceiling.
 */
const GSI_BUDGET_MS = 5_000;
const OPEN_METEO_BUDGET_MS = 5_000;
const AR_GSI_BUDGET_MS = 8_000;

/**
 * Combine an optional caller-provided abort signal (for explicit
 * cancellation) with a freshly minted per-attempt timeout. Each call
 * produces an independent signal, so two consecutive `withBudget` calls in
 * the same fallback function yield non-aliased signals.
 */
function withBudget(outer: AbortSignal | undefined, budgetMs: number): AbortSignal {
  const budget = AbortSignal.timeout(budgetMs);
  return outer ? AbortSignal.any([outer, budget]) : budget;
}

interface GSIElevationResponse {
  elevation: number | string;
  hsrc: string;
}

function isValidGSIResponse(data: unknown): data is GSIElevationResponse {
  if (typeof data !== 'object' || data === null || !('elevation' in data)) return false;
  const elevation = (data as { elevation: unknown }).elevation;
  return typeof elevation === 'number' || typeof elevation === 'string';
}

export async function rawGSIElevation(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<number> {
  const url = new URL('https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php');
  url.searchParams.set('lon', String(lon));
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('outtype', 'JSON');

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`GSI Elevation API error: ${res.status}`);

  const data: unknown = await res.json();

  if (!isValidGSIResponse(data)) {
    throw new Error('Invalid GSI API response format');
  }

  let elevation: number;
  if (typeof data.elevation === 'number') {
    elevation = data.elevation;
  } else {
    if (data.elevation === '-----' || data.elevation === '') {
      throw new Error('GSI elevation data not available for this location');
    }
    elevation = parseFloat(data.elevation);
  }

  if (!Number.isFinite(elevation)) {
    throw new Error(`GSI returned invalid elevation value: ${String(data.elevation)}`);
  }

  return Math.round(elevation);
}

export async function rawOpenMeteoElevation(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<number> {
  const url = new URL('https://api.open-meteo.com/v1/elevation');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Open-Meteo Elevation API error: ${res.status}`);

  const data = await res.json();
  const elevationArray = data?.elevation;
  if (!Array.isArray(elevationArray) || typeof elevationArray[0] !== 'number') {
    throw new Error('Open-Meteo elevation data missing or invalid');
  }

  return Math.round(elevationArray[0]);
}

/**
 * Try GSI → Open-Meteo. Throws ElevationServiceUnavailableError if both fail.
 * The throw is load-bearing for AC #3 (default mode must return 503 when all
 * sources are down) — do NOT swallow into a default value here.
 *
 * Each attempt gets a FRESH per-upstream timeout signal via `withBudget`, so
 * a slow/blackholed GSI does not propagate its aborted signal into the
 * Open-Meteo fallback (Codex PR #124 review). The optional caller-provided
 * `outerSignal` is honored for explicit cancellation: if it aborts during
 * GSI, the fallback is skipped and `ElevationServiceUnavailableError` is
 * thrown immediately rather than performing pointless network IO.
 */
export async function rawElevationWithFallback(
  lat: number,
  lon: number,
  outerSignal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'open-meteo' }> {
  try {
    const elevation = await rawGSIElevation(lat, lon, withBudget(outerSignal, GSI_BUDGET_MS));
    return { elevation, source: 'gsi' };
  } catch (gsiError) {
    // Caller explicitly cancelled (e.g. client navigated away) — propagate
    // instead of falling back. GSI's own per-attempt timeout firing does
    // NOT abort `outerSignal`, so the `aborted` check is a precise way to
    // distinguish caller cancellation from upstream failure.
    if (outerSignal?.aborted) {
      throw new ElevationServiceUnavailableError('Request cancelled by caller');
    }
    console.warn(
      '[elevation-proxy] GSI failed, falling back to Open-Meteo:',
      (gsiError as Error).message,
    );
  }

  try {
    const elevation = await rawOpenMeteoElevation(
      lat,
      lon,
      withBudget(outerSignal, OPEN_METEO_BUDGET_MS),
    );
    return { elevation, source: 'open-meteo' };
  } catch (openMeteoError) {
    throw new ElevationServiceUnavailableError(
      `All elevation sources failed: ${(openMeteoError as Error).message}`,
    );
  }
}

/**
 * Try GSI only. Returns DEFAULT_CAMERA_HEIGHT (1.6m) on failure — intentional
 * UX for AR camera positioning, NOT an outage signal. Never throws.
 */
export async function rawGSIElevationOnly(
  lat: number,
  lon: number,
  outerSignal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'default' }> {
  try {
    const elevation = await rawGSIElevation(lat, lon, withBudget(outerSignal, AR_GSI_BUDGET_MS));
    return { elevation, source: 'gsi' };
  } catch (error) {
    console.warn(
      '[elevation-proxy] GSI failed, using default camera height:',
      (error as Error).message,
    );
    return { elevation: DEFAULT_CAMERA_HEIGHT, source: 'default' };
  }
}
