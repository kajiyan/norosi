import type { CardinalDirection } from '@/lib/slices/sensorSlice';

export interface GpsCoordinate {
  latitude: number;
  longitude: number;
}

export interface CardinalOffset {
  latOffset: number;
  lonOffset: number;
}

const EARTH_RADIUS_M = 6371000;

export function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

export function haversineDistance(coord1: GpsCoordinate, coord2: GpsCoordinate): number {
  const lat1Rad = toRadians(coord1.latitude);
  const lat2Rad = toRadians(coord2.latitude);
  const deltaLatRad = toRadians(coord2.latitude - coord1.latitude);
  const deltaLonRad = toRadians(coord2.longitude - coord1.longitude);

  const a =
    Math.sin(deltaLatRad / 2) * Math.sin(deltaLatRad / 2) +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) * Math.sin(deltaLonRad / 2) * Math.sin(deltaLonRad / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_M * c;
}

export function calculateDestinationPoint(
  origin: GpsCoordinate,
  bearing: number,
  distance: number,
): GpsCoordinate {
  const lat1Rad = toRadians(origin.latitude);
  const lon1Rad = toRadians(origin.longitude);
  const bearingRad = toRadians(bearing);
  const angularDistance = distance / EARTH_RADIUS_M;

  const lat2Rad = Math.asin(
    Math.sin(lat1Rad) * Math.cos(angularDistance) +
      Math.cos(lat1Rad) * Math.sin(angularDistance) * Math.cos(bearingRad),
  );

  const lon2Rad =
    lon1Rad +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(angularDistance) * Math.cos(lat1Rad),
      Math.cos(angularDistance) - Math.sin(lat1Rad) * Math.sin(lat2Rad),
    );

  return {
    latitude: toDegrees(lat2Rad),
    longitude: toDegrees(lon2Rad),
  };
}

export function getCardinalBearing(direction: CardinalDirection): number {
  switch (direction) {
    case 'north':
      return 0;
    case 'east':
      return 90;
    case 'south':
      return 180;
    case 'west':
      return 270;
    default:
      return 0;
  }
}

export function calculateCardinalOffset(
  origin: GpsCoordinate,
  direction: CardinalDirection,
  distance: number,
): GpsCoordinate {
  const bearing = getCardinalBearing(direction);
  return calculateDestinationPoint(origin, bearing, distance);
}

export function calculateCardinalOffsets(
  origin: GpsCoordinate,
  distance: number,
): Record<CardinalDirection, GpsCoordinate> {
  return {
    north: calculateCardinalOffset(origin, 'north', distance),
    south: calculateCardinalOffset(origin, 'south', distance),
    east: calculateCardinalOffset(origin, 'east', distance),
    west: calculateCardinalOffset(origin, 'west', distance),
  };
}

export function validateGpsCoordinate(coord: GpsCoordinate): boolean {
  return (
    typeof coord.latitude === 'number' &&
    typeof coord.longitude === 'number' &&
    coord.latitude >= -90 &&
    coord.latitude <= 90 &&
    coord.longitude >= -180 &&
    coord.longitude <= 180 &&
    !isNaN(coord.latitude) &&
    !isNaN(coord.longitude)
  );
}

export function distanceBasedScale(distance: number, maxDistance: number = 1000): number {
  return Math.max(0.1, Math.min(1.0, 1.0 - distance / maxDistance));
}

/**
 * Map a GeolocationPositionError code to the user-facing message. Single source
 * for BOTH AR engines — /ar (`LocationBased`) and /ar8 (`norosiPlacement`)
 * surface the SAME copy in the shared Redux `gpsError` for the same error
 * (existing tests assert these exact strings).
 */
export function gpsErrorMessage(code: number): string {
  switch (code) {
    case 1:
      return 'Location permission denied';
    case 2:
      return 'Position unavailable';
    case 3:
      return 'Location timeout';
    default:
      return 'Unknown error';
  }
}

/**
 * Structured classification of a geolocation failure. Declared here (not in
 * sensorSlice) so utils never import from a slice; sensorSlice re-exports it.
 * `unsupported` has no GeolocationPositionError code — it is assigned directly
 * when `navigator.geolocation` is missing.
 *
 * Code-1 (PERMISSION_DENIED) is split into three states, because the code
 * alone cannot say WHY access wasn't granted:
 * - 'permission-denied'    — confirmed persistent block (Permissions API
 *                            reported 'denied'). Settings guidance is correct.
 * - 'permission-retryable' — not granted, Permissions API reported 'prompt'
 *                            (dismissed prompt, or a quiet-UI/embargo
 *                            auto-denial). Retry-first guidance; a re-prompt
 *                            is likely but NOT guaranteed.
 * - 'permission-ambiguous' — cannot tell (Apple/WebKit where the Permissions
 *                            API misreports denials as 'prompt', or no usable
 *                            Permissions API). Guidance: retry first, then
 *                            check settings if no prompt appears.
 */
export type GpsErrorKind =
  | 'permission-denied'
  | 'permission-retryable'
  | 'permission-ambiguous'
  | 'position-unavailable'
  | 'timeout'
  | 'unsupported'
  | 'unknown';

/**
 * True on Apple/WebKit platforms (all iOS browsers + desktop Safari) where
 * `navigator.permissions.query({name:'geolocation'})` is unreliable — Safari
 * reports 'prompt' even when access is denied — so the code-1 refinement into
 * blocked-vs-retryable must not be attempted there.
 */
export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    // Modern iPadOS masquerades as macOS but exposes touch points
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
    /^Apple/.test(navigator.vendor ?? '')
  );
}

/**
 * Whether the Permissions API can be trusted to refine a code-1 geolocation
 * failure into blocked-vs-retryable. Capability concern ONLY — which recovery
 * guidance to display is a separate concern (see utils/locationGuidance).
 */
export function canRefineGeolocationPermission(): boolean {
  return (
    !isApplePlatform() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.permissions?.query === 'function'
  );
}

/** Map a GeolocationPositionError code to a `GpsErrorKind`. */
export function gpsErrorKindFromCode(code: number): GpsErrorKind {
  switch (code) {
    case 1:
      // The code alone cannot distinguish block/dismissal — callers that can
      // consult the Permissions API refine this further (see sensorSlice)
      return 'permission-ambiguous';
    case 2:
      return 'position-unavailable';
    case 3:
      return 'timeout';
    default:
      return 'unknown';
  }
}
