import { latLngToCell, cellToLatLng } from 'h3-js';
import { ElevationServiceUnavailableError } from '@/lib/errors/ElevationAPIError';

/**
 * Browser-side proxy client for elevation lookups.
 *
 * Replaces direct calls to `fetchGSIElevation` / `fetchOpenMeteoElevation`
 * from client code with a single hop through `/api/elevation`, so the user's
 * IP / User-Agent never reach third-party services (Issue #61).
 *
 * The request is normalized to the H3 r11 CELL-CENTER before it leaves the
 * device. This is lossless: the route derives elevation solely from the r11
 * cell (it snaps whatever it receives to the same cell-center), so sending
 * the exact GPS fix adds no accuracy — it only spreads precise coordinates
 * into request URLs and CDN cache keys. Two users in the same ~25m cell now
 * also share one CDN cache entry instead of missing on sub-meter jitter.
 *
 * Deliberately has NO local L1 cache. The previous numeric-only
 * `elevationCache` could not represent mode/source and would mix AR's 1.6m
 * fallback into the default-mode mint flow. The route owns the only
 * cross-request cache (Upstash, H3 r11 cell-center keyed); CloudFront edge
 * cache absorbs repeat hits at the CDN layer.
 *
 * The `cached` field on the wire is dropped from the return value because
 * it is a transport-level detail (origin-side L2 hit, not CDN/browser hit)
 * with no meaning to the slice or UI layer.
 */

export interface ElevationProxyResponse {
  elevation: number;
  source: 'gsi' | 'open-meteo' | 'default';
  /**
   * True when the origin Lambda served from its Upstash L2 cache. Does NOT
   * reflect CloudFront/browser cache hits — both can serve the entire 200
   * verbatim with this field still `false`. Consumers downstream of the
   * proxy client do not see this field.
   */
  cached: boolean;
}

export async function fetchElevationViaProxy(
  lat: number,
  lon: number,
  mode: 'default',
  signal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'open-meteo' }>;
export async function fetchElevationViaProxy(
  lat: number,
  lon: number,
  mode: 'ar',
  signal?: AbortSignal,
): Promise<{ elevation: number; source: 'gsi' | 'default' }>;
export async function fetchElevationViaProxy(
  lat: number,
  lon: number,
  mode: 'default' | 'ar',
  signal?: AbortSignal,
): Promise<{ elevation: number; source: ElevationProxyResponse['source'] }> {
  // Validate BEFORE any network activity: an invalid coordinate must never
  // reach the wire (and h3-js would silently produce a garbage cell for it).
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    // No coordinate values in the message — error strings can end up in logs.
    throw new RangeError('Invalid coordinates for elevation lookup');
  }

  // Privacy: send the H3 r11 cell-center, not the exact GPS fix (see module doc).
  const [cellLat, cellLon] = cellToLatLng(latLngToCell(lat, lon, 11));

  const url = `/api/elevation?lat=${encodeURIComponent(String(cellLat))}&lon=${encodeURIComponent(String(cellLon))}&mode=${mode}`;

  // Use `credentials: 'same-origin'` (not `'omit'`).
  //
  // Staging (`stg.norosi.xyz`) sits behind a CloudFront viewer-request
  // function that enforces HTTP Basic Auth (see
  // `packages/infra/sst.config.ts` — only active when `!isProd`). The Fetch
  // spec's `'omit'` strips ambient HTTP authentication credentials in
  // addition to cookies, so the browser would not include the
  // `Authorization: Basic …` header it cached after the tester signed in,
  // and CloudFront would reject every `/api/elevation` request with 401
  // before the proxy route runs (Codex PR #124 review on commit 2c1552c).
  //
  // `'same-origin'` re-attaches Basic Auth for same-origin requests, which
  // unblocks the staging smoke path. The trade-off is that the `norosi_auth`
  // httpOnly JWT cookie now rides along on the proxy call too — acceptable
  // because (a) the route does not log request headers, (b) CloudFront
  // access logs do not include `Cookie` by default, and (c) the
  // `Cache-Control: public` cache key is URL-based, so the cookie does not
  // shard cache entries per user.
  const res = await fetch(url, { signal, credentials: 'same-origin' });

  if (res.status === 429) {
    throw new Error('Rate limit exceeded for elevation lookup');
  }
  if (res.status === 503) {
    throw new ElevationServiceUnavailableError('Elevation service temporarily unavailable');
  }
  if (!res.ok) {
    throw new Error(`Elevation proxy returned ${res.status}`);
  }

  const body = (await res.json()) as ElevationProxyResponse;
  return { elevation: body.elevation, source: body.source };
}
