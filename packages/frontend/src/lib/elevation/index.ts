import 'server-only';

// Re-export cache primitives from ./cache so existing dynamic imports in
// ElevationService.ts and tests continue to resolve from this module path.
// The cache itself lives in ./cache (no 'server-only' marker) so it stays
// importable from any future client-safe utility.
export { elevationCache, keyFor } from './cache';
import { elevationCache, keyFor } from './cache';

export async function fetchOpenMeteoElevation(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<number> {
  const k = keyFor(lat, lon);
  const cached = elevationCache.get(k);
  if (cached !== null) return cached;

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

  const elevation = Math.round(elevationArray[0]);
  elevationCache.set(k, elevation);
  return elevation;
}

/**
 * GSI Elevation API response type
 * @see https://maps.gsi.go.jp/development/elevation_s.html
 *
 * GSI returns `elevation` as **number** on success (e.g., 180.1) and as the
 * literal string `"-----"` when no elevation data is available for the
 * coordinates (海上 / 国外). The field is therefore `number | string` at the
 * wire level, with `hsrc` mirroring the `"-----"` sentinel on the failure
 * path. Older code assumed the field was always a string — that assumption
 * matched the unavailable sentinel but rejected every successful response.
 */
interface GSIElevationResponse {
  /** Elevation in meters (number) on success, or "-----" for unavailable. */
  elevation: number | string;
  /** Data source (e.g., "5m（レーザ）") or "-----" for unavailable. */
  hsrc: string;
}

/**
 * Type guard for valid GSI elevation response.
 *
 * Accepts both wire shapes — `{ elevation: number, hsrc: string }` for a
 * successful lookup and `{ elevation: "-----", hsrc: "-----" }` for the
 * unavailable sentinel. Disambiguation of the unavailable case happens later
 * in `fetchGSIElevation()` so the error message stays specific.
 */
function isValidGSIResponse(data: unknown): data is GSIElevationResponse {
  if (typeof data !== 'object' || data === null || !('elevation' in data)) return false;
  const elevation = (data as { elevation: unknown }).elevation;
  return typeof elevation === 'number' || typeof elevation === 'string';
}

/**
 * Fetch elevation from GSI (国土地理院) API.
 * This is the primary source for Japan locations, providing high accuracy data.
 *
 * API Documentation: https://maps.gsi.go.jp/development/elevation_s.html
 *
 * Response format:
 * - Success:     { "elevation": 25.3, "hsrc": "5m（レーザ）" }   // elevation = number
 * - Unavailable: { "elevation": "-----", "hsrc": "-----" }       // 海上 / 国外
 *
 * GSI returns `elevation` as a **number** on success; the legacy
 * string-form is also accepted defensively so a future wire-format flip
 * does not silently break AR positioning again.
 */
export async function fetchGSIElevation(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<number> {
  const k = keyFor(lat, lon);
  const cached = elevationCache.get(k);
  if (cached !== null) return cached;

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

  // Normalize the wire field to a single number. The success path returns
  // a native number; the string path is either the "-----" unavailable
  // sentinel or (defensively) a legacy numeric string that parseFloat
  // accepts. The empty-string check matches the legacy isElevationAvailable
  // contract for callers that depended on it.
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

  const roundedElevation = Math.round(elevation);
  elevationCache.set(k, roundedElevation);

  return roundedElevation;
}

/**
 * Fetch elevation with GSI → Open-Meteo fallback strategy.
 * This is the preferred method for getting elevation data.
 *
 * Priority:
 * 1. GSI API (高精度、日本国内推奨)
 * 2. Open-Meteo API (グローバルカバレッジ)
 */
export async function fetchElevationWithFallback(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'open-meteo' }> {
  // Try GSI first
  try {
    const elevation = await fetchGSIElevation(lat, lon, signal);
    return { elevation, source: 'gsi' };
  } catch (gsiError) {
    console.warn(
      '[Elevation] GSI API failed, falling back to Open-Meteo:',
      (gsiError as Error).message,
    );
  }

  // Fallback to Open-Meteo
  try {
    const elevation = await fetchOpenMeteoElevation(lat, lon, signal);
    return { elevation, source: 'open-meteo' };
  } catch (openMeteoError) {
    console.error('[Elevation] Open-Meteo API also failed:', (openMeteoError as Error).message);
    throw openMeteoError;
  }
}

/** Default camera height when GSI fails (human eye level in meters) */
const DEFAULT_CAMERA_HEIGHT = 1.6;

/**
 * Fetch elevation from GSI only, with fixed fallback.
 * No Open-Meteo fallback - returns default height on failure.
 * Used for AR camera positioning.
 *
 * @param lat - Latitude in degrees
 * @param lon - Longitude in degrees
 * @param signal - Optional AbortSignal for cancellation
 * @returns Elevation and source ('gsi' or 'default')
 */
export async function fetchGSIElevationOnly(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'default' }> {
  try {
    const elevation = await fetchGSIElevation(lat, lon, signal);
    return { elevation, source: 'gsi' };
  } catch (error) {
    console.warn('[Elevation] GSI failed, using default camera height:', (error as Error).message);
    return { elevation: DEFAULT_CAMERA_HEIGHT, source: 'default' };
  }
}
