import { createSlice, PayloadAction, createSelector, createAsyncThunk } from '@reduxjs/toolkit';
import type { RootState } from '@/lib/store';
import {
  gpsErrorKindFromCode,
  canRefineGeolocationPermission,
  type GpsErrorKind,
} from '@/utils/gpsUtils';

export type { GpsErrorKind };

/**
 * Structured rejection payload of `fetchCurrentLocation`. `message` keeps the
 * legacy `gpsError` string contract; `kind` drives UI branching
 * (LocationStatus, canSubmit) without string matching.
 */
export interface GpsFetchFailure {
  kind: GpsErrorKind;
  message: string;
}

export interface GpsPosition {
  latitude: number;
  longitude: number;
  altitude?: number;
  accuracy: number;
  timestamp: number;
  source?: 'auto' | 'manual';
}

export interface DeviceOrientation {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  timestamp: number;
}

export type ViewMode = 'map' | 'ar';
export type CardinalDirection = 'north' | 'south' | 'east' | 'west';

export interface DirectionalObject {
  direction: CardinalDirection;
  position: [number, number, number];
  distance: number;
  visible: boolean;
  color: string;
  name: string;
}

export interface ArObjectState {
  directionalObjects: DirectionalObject[];
  objectsVisible: boolean;
  displayDistance: number;
}

export interface MapViewport {
  longitude: number;
  latitude: number;
  zoom: number;
}

export interface SensorState {
  gpsPosition: GpsPosition | null;
  deviceOrientation: DeviceOrientation | null;
  gpsError: string | null;
  /**
   * Structured counterpart of `gpsError`. Owned EXCLUSIVELY by the
   * `fetchCurrentLocation` lifecycle (pending/fulfilled/rejected) — the AR
   * engines' `setGpsError` / `updateGpsPosition` must never touch it, so the
   * mint submit gate cannot be flipped by unrelated AR sensor traffic.
   */
  gpsErrorKind: GpsErrorKind | null;
  /**
   * Lifecycle of the LAST `fetchCurrentLocation` attempt. Owned exclusively
   * by the thunk (same rule as `gpsErrorKind`). `canSubmit` requires
   * 'succeeded' — "no structured error" is NOT the same as "the most recent
   * fetch succeeded" (an AR error action clearing state must not re-enable
   * submission with stale coordinates).
   */
  locationFetchStatus: 'idle' | 'pending' | 'succeeded' | 'failed';
  orientationError: string | null;
  isGpsActive: boolean;
  isOrientationActive: boolean;
  isFetchingLocation: boolean;
  viewMode: ViewMode;
  arObjects: ArObjectState;
  /** Flag to request map centering animation (set by dialog, cleared by map) */
  shouldCenterMap: boolean;
  /** Last known MapComponent viewport for restoration on remount */
  lastMapViewport: MapViewport | null;
  /** Whether AR permissions were denied (GPS, camera, or orientation) */
  arPermissionDenied: boolean;
  /**
   * Whether iOS DeviceOrientation permission has been granted (via
   * ViewToggle's preflight). Symmetric to `arPermissionDenied`. Surfaced so
   * `DeviceOrientationControls` can skip its `click`/`touchend` wait when the
   * grant already happened at toggle time. Non-iOS browsers leave this
   * `false` and rely on the legacy fallback path.
   */
  arPermissionGranted: boolean;
}

const initialState: SensorState = {
  gpsPosition: null,
  deviceOrientation: null,
  gpsError: null,
  gpsErrorKind: null,
  locationFetchStatus: 'idle',
  orientationError: null,
  isGpsActive: false,
  isOrientationActive: false,
  isFetchingLocation: false,
  viewMode: 'map',
  shouldCenterMap: false,
  lastMapViewport: null,
  arPermissionDenied: false,
  arPermissionGranted: false,
  arObjects: {
    directionalObjects: [
      {
        direction: 'north',
        position: [0, 0, 0],
        distance: 50,
        visible: true,
        color: '#ff6b6b',
        name: 'North',
      },
      {
        direction: 'south',
        position: [0, 0, 0],
        distance: 50,
        visible: true,
        color: '#ffd93d',
        name: 'South',
      },
      {
        direction: 'east',
        position: [0, 0, 0],
        distance: 50,
        visible: true,
        color: '#6bcf7f',
        name: 'East',
      },
      {
        direction: 'west',
        position: [0, 0, 0],
        distance: 50,
        visible: true,
        color: '#6b9cff',
        name: 'West',
      },
    ],
    objectsVisible: true,
    displayDistance: 50,
  },
};

// Development fallback location (Tokyo Station)
// Only used when geolocation completely fails in development
const DEV_FALLBACK_LOCATION: GpsPosition = {
  latitude: 35.681236,
  longitude: 139.767125,
  altitude: undefined,
  accuracy: 1000, // Low accuracy to indicate it's fallback
  timestamp: Date.now(),
  source: 'manual',
};

const GPS_ERROR_MESSAGES: Record<GpsErrorKind, string> = {
  'permission-denied':
    'Location access is blocked for this site. Please enable it in your browser settings.',
  'permission-retryable':
    "Location access wasn't granted. Please retry and choose Allow if the prompt appears.",
  'permission-ambiguous':
    "Location access wasn't granted. Please retry, or check your location settings.",
  'position-unavailable':
    'Location information unavailable. Please check your device settings and ensure location services are enabled.',
  timeout: 'Location request timed out. Please try again.',
  unsupported: 'Geolocation is not supported by your browser',
  unknown: 'Unknown geolocation error',
};

/**
 * Refine a code-1 (PERMISSION_DENIED) failure. The code alone cannot say why
 * access wasn't granted — a dismissed prompt, Chromium's quiet-UI/embargo
 * auto-denial, a persistent site block, and (on iOS) the OS-level Location
 * Services toggle all surface as code 1.
 *
 * Where the Permissions API is trustworthy (non-Apple — Safari reports
 * 'prompt' even for real denials):
 * - state 'denied'  → 'permission-denied'   (confirmed block, settings help)
 * - state 'prompt'  → 'permission-retryable' (retry-first; a re-prompt is
 *   likely but NOT guaranteed under quiet-UI embargo, and NOT asserted as
 *   "you closed the prompt" — quiet-UI auto-denials look identical)
 * Everything else — Apple platforms, missing/failed Permissions API, or an
 * inconsistent state — is 'permission-ambiguous': the UI advises Retry first,
 * then settings if no prompt appears.
 */
const classifyPermissionDenial = async (): Promise<GpsFetchFailure> => {
  if (canRefineGeolocationPermission()) {
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      if (status?.state === 'prompt') return gpsFailure('permission-retryable');
      if (status?.state === 'denied') return gpsFailure('permission-denied');
    } catch {
      // fall through to ambiguous
    }
  }
  return gpsFailure('permission-ambiguous');
};

const getPosition = (options: PositionOptions): Promise<GeolocationPosition> =>
  new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, options),
  );

const toGpsPosition = (position: GeolocationPosition): GpsPosition => ({
  latitude: position.coords.latitude,
  longitude: position.coords.longitude,
  altitude: position.coords.altitude ?? undefined,
  accuracy: position.coords.accuracy,
  timestamp: position.timestamp,
  source: 'manual',
});

const gpsFailure = (kind: GpsErrorKind, message?: string): GpsFetchFailure => ({
  kind,
  message: message || GPS_ERROR_MESSAGES[kind],
});

// Async thunk for fetching current location manually.
// PERMISSION_DENIED (code 1) is terminal: on iOS Safari with OS-level Location
// Services off, every request fails instantly with code 1 and no prompt, so a
// low-accuracy retry or dev fallback would only mask the denial. Codes 2/3 get
// exactly one low-accuracy (network-based) retry.
// NOTE: `state` は generic 指定しない — RootState を要求すると sensor reducer
// のみのテスト store から dispatch できなくなる。condition 内でのみ narrow する。
export const fetchCurrentLocation = createAsyncThunk<
  GpsPosition,
  void,
  { rejectValue: GpsFetchFailure }
>(
  'sensor/fetchCurrentLocation',
  async (_, { rejectWithValue }) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return rejectWithValue(gpsFailure('unsupported'));
    }

    try {
      return toGpsPosition(
        await getPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }),
      );
    } catch (error) {
      const err = error as GeolocationPositionError;
      if (err.code === 1) {
        return rejectWithValue(await classifyPermissionDenial());
      }

      // If high accuracy fails (unavailable/timeout), try lower accuracy (Wi-Fi/IP)
      console.warn('High accuracy geolocation failed, trying low accuracy:', err.message);
      try {
        return toGpsPosition(
          await getPosition({
            enableHighAccuracy: false, // Use network-based location
            timeout: 15000,
            maximumAge: 60000, // Allow cached location up to 1 minute old
          }),
        );
      } catch (fallbackError) {
        const fbErr = fallbackError as GeolocationPositionError;
        if (fbErr.code === 1) {
          return rejectWithValue(await classifyPermissionDenial());
        }
        // In development, use fallback location when acquisition fails (never on denial)
        if (process.env.NODE_ENV === 'development') {
          console.warn(
            'All geolocation methods failed. Using development fallback location (Tokyo Station).',
          );
          return { ...DEV_FALLBACK_LOCATION, timestamp: Date.now() };
        }
        const kind = gpsErrorKindFromCode(fbErr.code);
        return rejectWithValue(gpsFailure(kind, kind === 'unknown' ? fbErr.message : undefined));
      }
    }
  },
  {
    // Single-flight: modal auto-fetch, the map GPS button, Retry, and
    // StrictMode's doubled effects would otherwise start concurrent native
    // requests. An aborted dispatch emits no actions at all, so existing
    // fire-and-forget callers and weatherTriggerMiddleware are unaffected.
    condition: (_, { getState }) =>
      !(getState() as { sensor?: SensorState }).sensor?.isFetchingLocation,
  },
);

const sensorSlice = createSlice({
  name: 'sensor',
  initialState,
  reducers: {
    // NOTE (AR paths): neither reducer below touches `gpsErrorKind` /
    // `locationFetchStatus` — those are owned by the fetchCurrentLocation
    // lifecycle. An AR watchPosition update or error must never make the
    // mint gate believe the modal's own fetch succeeded.
    updateGpsPosition: (state, action: PayloadAction<GpsPosition>) => {
      state.gpsPosition = action.payload;
      state.gpsError = null;
    },
    setGpsError: (state, action: PayloadAction<string | null>) => {
      state.gpsError = action.payload;
      // Preserve last known gpsPosition on transient errors (timeout, unavailable)
      // so that mint button and map remain functional with stale-but-valid data.
    },
    setGpsActive: (state, action: PayloadAction<boolean>) => {
      state.isGpsActive = action.payload;
    },

    updateDeviceOrientation: (state, action: PayloadAction<DeviceOrientation>) => {
      state.deviceOrientation = action.payload;
      state.orientationError = null;
    },
    setOrientationError: (state, action: PayloadAction<string | null>) => {
      state.orientationError = action.payload;
    },
    setOrientationActive: (state, action: PayloadAction<boolean>) => {
      state.isOrientationActive = action.payload;
    },

    setViewMode: (state, action: PayloadAction<ViewMode>) => {
      state.viewMode = action.payload;
    },

    updateDirectionalObjectPositions: (state, action: PayloadAction<DirectionalObject[]>) => {
      state.arObjects.directionalObjects = action.payload;
    },

    /** Request map to center on current GPS position */
    requestMapCenter: (state) => {
      state.shouldCenterMap = true;
    },

    /** Clear the map center request (called by map after animation) */
    clearMapCenterRequest: (state) => {
      state.shouldCenterMap = false;
    },

    /** Save last MapComponent viewport for restoration on remount */
    setLastMapViewport: (state, action: PayloadAction<MapViewport>) => {
      state.lastMapViewport = action.payload;
    },

    /** Mark AR as denied due to permission rejection */
    setArPermissionDenied: (state, action: PayloadAction<boolean>) => {
      state.arPermissionDenied = action.payload;
    },

    /**
     * Mark iOS motion permission as granted (set by ViewToggle's preflight).
     * Consumed by `DeviceOrientationControls` to skip the `click`/`touchend`
     * gate. See plan: `fix/ios-device-orientation-permission-handoff`.
     */
    setArPermissionGranted: (state, action: PayloadAction<boolean>) => {
      state.arPermissionGranted = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchCurrentLocation.pending, (state) => {
        state.isFetchingLocation = true;
        state.locationFetchStatus = 'pending';
        state.gpsError = null;
        state.gpsErrorKind = null;
      })
      .addCase(fetchCurrentLocation.fulfilled, (state, action) => {
        state.gpsPosition = action.payload;
        state.isFetchingLocation = false;
        state.locationFetchStatus = 'succeeded';
        state.gpsError = null;
        state.gpsErrorKind = null;
      })
      .addCase(fetchCurrentLocation.rejected, (state, action) => {
        state.isFetchingLocation = false;
        state.locationFetchStatus = 'failed';
        const failure = action.payload;
        state.gpsError = failure?.message ?? action.error.message ?? 'Unknown geolocation error';
        state.gpsErrorKind = failure?.kind ?? 'unknown';
        // A confirmed block — or an ambiguous failure that may BE a real
        // denial (the iOS OS-level case) — clears the held coordinates so
        // Light/Mint can never send a stale position. 'permission-retryable'
        // (query said 'prompt' — a re-prompt is likely, not guaranteed) and
        // timeout/unavailable keep the last known position for the map
        // marker; the locationFetchStatus gate blocks submission either way.
        if (
          state.gpsErrorKind === 'permission-denied' ||
          state.gpsErrorKind === 'permission-ambiguous'
        ) {
          state.gpsPosition = null;
        }
      });
  },
});

export const {
  updateGpsPosition,
  setGpsError,
  setGpsActive,
  updateDeviceOrientation,
  setOrientationError,
  setOrientationActive,
  setViewMode,
  updateDirectionalObjectPositions,
  requestMapCenter,
  clearMapCenterRequest,
  setLastMapViewport,
  setArPermissionDenied,
  setArPermissionGranted,
} = sensorSlice.actions;

export const selectGpsPosition = (state: RootState): GpsPosition | null =>
  state.sensor?.gpsPosition ?? null;

export const selectDeviceOrientation = (state: RootState): DeviceOrientation | null =>
  state.sensor?.deviceOrientation ?? null;

export const selectViewMode = (state: RootState): ViewMode => state.sensor?.viewMode ?? 'map';

export const selectSensorErrors = createSelector(
  [
    (state: RootState) => state.sensor?.gpsError ?? null,
    (state: RootState) => state.sensor?.orientationError ?? null,
  ],
  (gps, orientation) => ({ gps, orientation }),
);

export const selectSensorStatus = createSelector(
  [
    (state: RootState) => Boolean(state.sensor?.isGpsActive),
    (state: RootState) => Boolean(state.sensor?.isOrientationActive),
  ],
  (isGpsActive, isOrientationActive) => ({ isGpsActive, isOrientationActive }),
);

export const selectArObjectsState = createSelector(
  [
    (state: RootState) => state.sensor?.arObjects.directionalObjects ?? [],
    (state: RootState) => state.sensor?.arObjects.objectsVisible ?? false,
    (state: RootState) => state.sensor?.arObjects.displayDistance ?? 50,
  ],
  (directionalObjects, objectsVisible, displayDistance) => ({
    directionalObjects,
    objectsVisible,
    displayDistance,
  }),
);

export const selectIsFetchingLocation = (state: RootState): boolean =>
  state.sensor?.isFetchingLocation ?? false;

export const selectGpsError = (state: RootState): string | null => state.sensor?.gpsError ?? null;

export const selectGpsErrorKind = (state: RootState): GpsErrorKind | null =>
  state.sensor?.gpsErrorKind ?? null;

/**
 * Lifecycle of the last `fetchCurrentLocation` attempt. This — not the
 * absence of `gpsErrorKind` — is the submit gate: 'succeeded' means the most
 * recent explicit fetch resolved with fresh coordinates.
 */
export const selectLocationFetchStatus = (state: RootState): SensorState['locationFetchStatus'] =>
  state.sensor?.locationFetchStatus ?? 'idle';

/** UI-facing location acquisition status consumed by `LocationStatus`. */
export type LocationUiStatus =
  | 'requesting'
  | 'ready'
  | 'permission-denied'
  | 'permission-retryable'
  | 'permission-ambiguous'
  | 'timeout-unavailable'
  | 'unsupported';

export const selectLocationUiStatus = createSelector(
  [selectLocationFetchStatus, selectGpsErrorKind],
  (fetchStatus, kind): LocationUiStatus => {
    switch (fetchStatus) {
      case 'succeeded':
        return 'ready';
      case 'failed':
        if (kind === 'permission-denied') return 'permission-denied';
        if (kind === 'permission-retryable') return 'permission-retryable';
        if (kind === 'permission-ambiguous') return 'permission-ambiguous';
        if (kind === 'unsupported') return 'unsupported';
        return 'timeout-unavailable';
      case 'pending':
      case 'idle':
      default:
        // 'idle' covers the initial frame before the modal's auto-fetch
        // effect dispatches `pending` — a stale position must not present
        // as "ready" before this modal's own fetch has succeeded.
        return 'requesting';
    }
  },
);

export const selectShouldCenterMap = (state: RootState): boolean =>
  state.sensor?.shouldCenterMap ?? false;

export const selectLastMapViewport = (state: RootState): MapViewport | null =>
  state.sensor?.lastMapViewport ?? null;

export const selectLastMapZoom = createSelector(
  [selectLastMapViewport],
  (viewport) => viewport?.zoom ?? null,
);

export const selectArPermissionDenied = (state: RootState): boolean =>
  state.sensor?.arPermissionDenied ?? false;

/** True when iOS motion permission was granted via ViewToggle's preflight. */
export const selectArPermissionGranted = (state: RootState): boolean =>
  state.sensor?.arPermissionGranted ?? false;

export default sensorSlice.reducer;
