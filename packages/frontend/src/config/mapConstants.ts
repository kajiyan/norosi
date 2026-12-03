export const MAP_CONFIG = {
  STYLES: {
    POSITRON: 'https://tiles.openfreemap.org/styles/positron',
    DARK: 'https://tiles.openfreemap.org/styles/dark',
    DEFAULT_ZOOM: 16,
    JAPAN_OVERVIEW_ZOOM: 5, // モバイル想定の overview ズーム (本州中心、沖縄・南西諸島は画面外になり得る)
    // The map's zoom range, given to <Map> AND accepted from `/@lat,lng,zoomz` URLs, so
    // every position the map writes into the URL opens again (MapLibre's defaults).
    MIN_ZOOM: 0,
    MAX_ZOOM: 22,
  },

  LOCATIONS: {
    TOKYO: {
      longitude: 139.766084,
      latitude: 35.681382,
      name: 'Tokyo',
    },
    JAPAN_CENTER: {
      longitude: 137.0,
      latitude: 37.5,
      name: 'Japan',
    },
  },

  PERFORMANCE: {
    MAX_VISIBLE_MARKERS: 100,
    DEBOUNCE_MS: 300,
    ANIMATION_DURATION_MS: 10000,
  },

  H3_RESOLUTIONS: {
    HIGH_DETAIL: 12, // Individual tokens
    MEDIUM_DETAIL: 9, // Medium areas
    LOW_DETAIL: 7, // Large areas
  },

  // Hotspot configuration for dynamic initial map positioning
  HOTSPOT: {
    RESOLUTION: 8, // r8 = district level (~500m)
    TOP_N: 10, // Consider top 10 hotspots
    PERSIST_SESSION: true, // Use same hotspot within browser session
  },
} as const;

// Tokyo fallback used only when H3 decoding of a cached hotspot fails
export const INITIAL_VIEW_STATE = {
  longitude: MAP_CONFIG.LOCATIONS.TOKYO.longitude,
  latitude: MAP_CONFIG.LOCATIONS.TOKYO.latitude,
  zoom: MAP_CONFIG.STYLES.DEFAULT_ZOOM,
} as const;

// Japan overview view state (for initial hotspot discovery animation)
export const JAPAN_OVERVIEW_VIEW_STATE = {
  longitude: MAP_CONFIG.LOCATIONS.JAPAN_CENTER.longitude,
  latitude: MAP_CONFIG.LOCATIONS.JAPAN_CENTER.latitude,
  zoom: MAP_CONFIG.STYLES.JAPAN_OVERVIEW_ZOOM,
} as const;

// Error messages (English, for state and logs; MapError renders Map.mapError.loadFailed)
export const MAP_ERROR_MESSAGES = {
  LOAD_FAILED: 'Failed to load the map',
  NETWORK_ERROR: 'A network error occurred',
  TOKENS_LOAD_ERROR: 'Failed to load NFTs',
} as const;
