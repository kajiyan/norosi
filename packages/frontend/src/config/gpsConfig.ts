export const GPS_CONFIG = {
  // Initialization delay before starting GPS
  INIT_DELAY_MS: 100,

  // GPS cache validity period
  MAX_WATCH_AGE_MS: 10000,

  // Minimum distance for position update
  MIN_DISTANCE_M: 5,

  // Normal accuracy threshold (allows indoor WiFi + cellular)
  MIN_ACCURACY_M: 150,

  // Relaxed accuracy threshold during initialization (allows cellular-only startup)
  INIT_MAX_ACCURACY_M: 300,
} as const;

export const RECOVERY_CONFIG = {
  CONTEXT_RETRY_MAX: 2,
  CONTEXT_BACKOFF_MS: [200, 500, 1000] as const,
  // Issue #66: rolling-window context-loss fallback to MapView.
  // iPhone Safari iOS 17+ で background→foreground 後の連続 WebGL context lost
  // (WebKit bug #261331 / #262628) の際、Canvas remount が連続失敗するシナリオに
  // 対する safety net。WINDOW_MS 内に THRESHOLD 回発火したら remount を諦めて
  // setViewMode('map') を dispatch し、route-level fallback (app/[locale]/ar/
  // [[...coords]]/page.tsx) が router.replace で / へ戻す（Issue #386 以降はソフトナビ）。
  CONTEXT_LOSS_THRESHOLD: 3,
  CONTEXT_LOSS_WINDOW_MS: 30_000,
} as const;

/**
 * Valid weather color indices (0-12)
 *
 * Weather types:
 * 0: Clear Sky, 1: Mainly Clear, 2: Partly Cloudy, 3: Overcast,
 * 4: Drizzle, 5: Slight Rain, 6: Moderate Rain, 7: Freezing Rain,
 * 8: Heavy Rain, 9: Thunderstorm, 10: Heavy Thunderstorm,
 * 11: Snow, 12: Fog (names: Common.weather, #423)
 */
export type WeatherColorIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

/**
 * Type guard for valid weather color index
 */
export function isValidWeatherColorIndex(index: number | null): index is WeatherColorIndex {
  return index !== null && Number.isInteger(index) && index >= 0 && index <= 12;
}

/**
 * Weather-based visibility configuration
 * Maps weather colorIndex (0-12) to maximum render distance in meters
 */
export const WEATHER_VISIBILITY_CONFIG: Record<WeatherColorIndex, number> = {
  0: 10000, // Clear Sky - 10km
  1: 8000, // Mainly Clear - 8km
  2: 6000, // Partly Cloudy - 6km
  3: 4000, // Overcast - 4km
  4: 3000, // Drizzle - 3km
  5: 2500, // Slight Rain - 2.5km
  6: 2000, // Moderate Rain - 2km
  7: 1500, // Freezing Rain - 1.5km
  8: 1200, // Heavy Rain - 1.2km
  9: 1100, // Thunderstorm - 1.1km
  10: 1000, // Heavy Thunderstorm - 1km (minimum)
  11: 1500, // Snow - 1.5km
  12: 1000, // Fog - 1km (minimum)
} as const;
