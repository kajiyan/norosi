import { MAP_CONFIG } from '@/config/mapConstants';

export interface URLCoordinates {
  latitude: number;
  longitude: number;
  zoom: number;
}

/**
 * Query parameter naming the selected NFT (`?select=<tokenId>`): the map selects that
 * token — never a neighbour — once it is loaded (useMapTokenSelection), and keeps the
 * parameter as the selection state, rewriting it as the selection changes
 * (useMapNavigation): `/?select=` while an NFT is selected, the position `/@…` otherwise.
 * The item / collection pages link to `/@lat,lng,zoomz?select=<tokenId>` (useLinkedToken).
 */
export const SELECT_TOKEN_PARAM = 'select';

/**
 * The route of a pathname without the map's trailing `/@lat,lng,zoomz` position
 * (`/@…` → `/`, `/en/@…` → `/en`, `/ar/@…` → `/ar`). The map rewrites that segment on
 * every pan (useMapNavigation), so anything reacting to the route compares this instead.
 */
export function withoutMapPosition(pathname: string): string {
  return pathname.replace(/\/(?:@|%40)[^/]*$/, '') || '/';
}

/**
 * Build a coordinate URL for map navigation
 * @example buildCoordinateUrl(35.6789, 139.7654, 16) => "/@35.678900,139.765400,16z"
 * @example buildCoordinateUrl(35.6789, 139.7654, 16, { selectTokenId: '35678900139765400' }) => "/@35.678900,139.765400,16z?select=35678900139765400"
 */
export function buildCoordinateUrl(
  latitude: number,
  longitude: number,
  zoom: number = MAP_CONFIG.STYLES.DEFAULT_ZOOM,
  { selectTokenId }: { selectTokenId?: string } = {},
): string {
  // 6 decimal places = ~0.1m: the contract's own precision (millionths of a degree),
  // and a few pixels at the deepest zoom (22) the map writes into the URL
  const lat = latitude.toFixed(6);
  const lng = longitude.toFixed(6);
  // 2 decimal places keeps a pinch-zoomed level; Number() drops trailing zeros (16 → "16z")
  const path = `/@${lat},${lng},${Number(zoom.toFixed(2))}z`;
  return selectTokenId
    ? `${path}?${SELECT_TOKEN_PARAM}=${encodeURIComponent(selectTokenId)}`
    : path;
}

/**
 * Parse coordinate URL params into coordinates
 * @example parseCoordinateUrl(['@35.6789,139.7654,16z']) => { latitude: 35.6789, longitude: 139.7654, zoom: 16 }
 * @example parseCoordinateUrl(['%4035.6789,139.7654,16z']) => { latitude: 35.6789, longitude: 139.7654, zoom: 16 }
 */
export function parseCoordinateUrl(coords?: string[]): URLCoordinates | null {
  if (!coords?.length) {
    return null;
  }

  // Decode URL-encoded characters (e.g., %40 -> @). A malformed percent
  // sequence (e.g. /ar/%E0%A4%A) makes decodeURIComponent throw URIError —
  // unguarded, that crashes the page during render (this parser runs inside
  // useURLCoordinates' useMemo). Treat it as "no coordinates" instead.
  let segment: string;
  try {
    segment = decodeURIComponent(coords[0]);
  } catch {
    return null;
  }

  if (!segment?.startsWith('@')) {
    return null;
  }

  const parts = segment.slice(1).split(',');

  if (parts.length !== 3) {
    return null;
  }

  const latitude = parseFloat(parts[0]);
  const longitude = parseFloat(parts[1]);
  const zoomStr = parts[2];
  const zoom = parseFloat(zoomStr.replace(/z$/i, ''));

  // Validate latitude: -90 to 90
  if (isNaN(latitude) || latitude < -90 || latitude > 90) return null;

  // Validate longitude: -180 to 180
  if (isNaN(longitude) || longitude < -180 || longitude > 180) return null;

  // Validate zoom: MIN_ZOOM to MAX_ZOOM
  if (isNaN(zoom) || zoom < MAP_CONFIG.STYLES.MIN_ZOOM || zoom > MAP_CONFIG.STYLES.MAX_ZOOM)
    return null;

  return { latitude, longitude, zoom };
}
