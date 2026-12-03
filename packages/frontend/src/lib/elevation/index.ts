import 'server-only';
import { fetchOpenMeteo } from '../openMeteoFetch';

// Answers are not cached. Elevation differs from point to point, and a cache keyed by a ~2 km
// cell gave a mint the elevation of another point looked up nearby in the 5 minutes before
// (removed 2026-11-18). Elevation is looked up only when a mint is signed, once per point.

export async function fetchOpenMeteoElevation(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<number> {
  const url = new URL('https://api.open-meteo.com/v1/elevation');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));

  const res = await fetchOpenMeteo(url, signal);
  if (!res.ok) throw new Error(`Open-Meteo Elevation API error: ${res.status}`);

  const data = await res.json();
  const elevationArray = data?.elevation;
  if (!Array.isArray(elevationArray) || typeof elevationArray[0] !== 'number') {
    throw new Error('Open-Meteo elevation data missing or invalid');
  }

  return Math.round(elevationArray[0]);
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

const GSI_TIMEOUT_MS = 5_000;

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
  const url = new URL('https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php');
  url.searchParams.set('lon', String(lon));
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('outtype', 'JSON');

  // GSI normally answers in well under a second. One that has not answered in GSI_TIMEOUT_MS is
  // treated as down, so the Open-Meteo fallback still gets the rest of /api/signature's budget
  // (without this, a hung GSI used it all up and the fallback started already aborted). The cost:
  // a GSI answer slower than that is dropped for Open-Meteo's (a coarser DEM, but a real
  // elevation for the point), or the mint is refused if Open-Meteo fails too. How often: the
  // "GSI did not answer in 5000 ms" warning in the server log.
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new Error(`GSI did not answer in ${GSI_TIMEOUT_MS} ms`)),
    GSI_TIMEOUT_MS,
  );
  try {
    const res = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
    });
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

    return Math.round(elevation);
  } finally {
    clearTimeout(timer);
  }
}
