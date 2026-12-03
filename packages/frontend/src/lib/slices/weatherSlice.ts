import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import { getAccount } from '@wagmi/core';
import type { RootState } from '@/lib/store';
import { config } from '@/lib/wagmi';
import { createLogger } from '@/utils/logger';
import { createNetworkFailure, parseClientFailure, type ClientFailure } from '@/lib/api/retryIssue';
import { CLIENT_READ_REQUEST_TIMEOUT_MS, createBoundedAbortSignal } from '@/lib/api/boundedAbort';

const log = createLogger('weatherSlice');

export type ColorIndexSource = 'api' | 'cache' | 'seasonal_default';

export interface WeatherState {
  colorIndex: number | null;
  colorIndexSource: ColorIndexSource | null;
  loading: boolean;
  failure: ClientFailure | null;
  lastFetchLocation: { lat: number; lon: number } | null;
  fetchedAt: number | null;
  hasFetched: boolean;
  activeRequestId: string | null;
  activeManualRequestId: string | null;
}

const initialState: WeatherState = {
  colorIndex: null,
  colorIndexSource: null,
  loading: false,
  failure: null,
  lastFetchLocation: null,
  fetchedAt: null,
  hasFetched: false,
  activeRequestId: null,
  activeManualRequestId: null,
};

export interface FetchWeatherParams {
  lat: number;
  lon: number;
  /** Only an explicit banner action may cross a server-directed retry gate. */
  manualRetry?: true;
  /** Deadline of the exact gate acknowledged by the user's retry click. */
  acknowledgedRetryAtClientMs?: number;
}

interface FetchWeatherResult {
  colorIndex: number;
  colorIndexSource: ColorIndexSource;
  location: { lat: number; lon: number };
  timestamp: number;
}

const WEATHER_FAILURE_MESSAGE =
  'Weather data is temporarily unavailable. Please try again when the retry button is enabled.';

export const fetchWeather = createAsyncThunk<
  FetchWeatherResult,
  FetchWeatherParams,
  { state: RootState; rejectValue: ClientFailure }
>(
  'weather/fetch',
  async ({ lat, lon }, { signal, rejectWithValue }) => {
    const boundedAbort = createBoundedAbortSignal(signal, CLIENT_READ_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch('/api/weather', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ latitude: lat, longitude: lon }),
        signal: boundedAbort.signal,
      });

      if (!response.ok) {
        return rejectWithValue(
          await parseClientFailure(response, {
            fallbackMessage: WEATHER_FAILURE_MESSAGE,
            maxRetryAfterSeconds: 60,
            fallbackRetryAfterSeconds: 60,
          }),
        );
      }

      const data = (await response.json()) as {
        colorIndex: number;
        colorIndexSource: ColorIndexSource;
      };

      return {
        colorIndex: data.colorIndex,
        colorIndexSource: data.colorIndexSource,
        location: { lat, lon },
        timestamp: Date.now(),
      };
    } catch {
      if (signal?.aborted) {
        return rejectWithValue(createNetworkFailure('Weather request was cancelled.'));
      }
      return rejectWithValue(createNetworkFailure(WEATHER_FAILURE_MESSAGE));
    } finally {
      boundedAbort.cleanup();
    }
  },
  {
    condition: (arg, { getState }) => {
      const { weather } = getState();

      const failure = weather?.failure;
      const acknowledgesCurrentGate =
        arg.manualRetry &&
        failure?.requiresManualRetry &&
        arg.acknowledgedRetryAtClientMs === failure.retry.retryAtClientMs;

      // Only fetch once in the ordinary flow. A preserved manual gate can
      // coexist with data from a newer request, and must remain dismissible
      // through exactly one explicit retry.
      if (weather?.hasFetched && !acknowledgesCurrentGate) {
        log.debug('Skipped: already fetched');
        return false;
      }

      // Prevent duplicate ordinary requests and retry-button double clicks,
      // while allowing an explicit retry to supersede a hung pre-gate request.
      if (
        weather?.loading &&
        (!acknowledgesCurrentGate || (weather.activeManualRequestId ?? null) !== null)
      ) {
        log.debug('Skipped: already loading');
        return false;
      }

      // A server-directed 429/503 gate remains authoritative even after its
      // countdown reaches zero. Automatic GPS/wallet triggers never retry it;
      // only the banner may opt in, and never before the local monotonic gate.
      if (failure?.requiresManualRetry) {
        if (!acknowledgesCurrentGate) {
          log.debug('Skipped: explicit retry required');
          return false;
        }
        if (Date.now() < failure.retry.retryAtClientMs) {
          log.debug('Skipped: retry window not reached');
          return false;
        }
      } else if (arg.manualRetry) {
        return false;
      }

      // Skip if wallet not connected (defense-in-depth)
      const account = getAccount(config);
      if (!account.isConnected) {
        log.debug('Skipped: wallet not connected');
        return false;
      }

      return true;
    },
  },
);

const weatherSlice = createSlice({
  name: 'weather',
  initialState,
  reducers: {
    clearWeather: (state) => {
      const retryGate = state.failure?.requiresManualRetry ? state.failure : null;
      state.colorIndex = null;
      state.colorIndexSource = null;
      state.loading = false;
      state.failure = retryGate;
      state.lastFetchLocation = null;
      state.fetchedAt = null;
      state.hasFetched = false;
      state.activeRequestId = null;
      state.activeManualRequestId = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchWeather.pending, (state, action) => {
        state.loading = true;
        state.activeRequestId = action.meta.requestId;
        if (action.meta.arg.manualRetry) {
          state.activeManualRequestId = action.meta.requestId;
        }
        if (!action.meta.arg.manualRetry) {
          state.failure = null;
        }
        state.lastFetchLocation = {
          lat: action.meta.arg.lat,
          lon: action.meta.arg.lon,
        };
      })
      .addCase(fetchWeather.fulfilled, (state, action) => {
        if (state.activeManualRequestId === action.meta.requestId) {
          state.activeManualRequestId = null;
        }
        if (state.activeRequestId !== action.meta.requestId) return;
        const { colorIndex, colorIndexSource, location, timestamp } = action.payload;

        state.loading = false;
        state.activeRequestId = null;
        state.colorIndex = colorIndex;
        state.colorIndexSource = colorIndexSource;
        state.lastFetchLocation = location;
        state.fetchedAt = timestamp;
        state.hasFetched = true;
        // Clear only the exact gate acknowledged by this manual attempt. A
        // newer 429/503 observed while it was in flight remains authoritative.
        const acknowledgesCurrentGate =
          action.meta.arg.manualRetry &&
          state.failure?.requiresManualRetry &&
          action.meta.arg.acknowledgedRetryAtClientMs === state.failure.retry.retryAtClientMs;
        if (!state.failure?.requiresManualRetry || acknowledgesCurrentGate) {
          state.failure = null;
        }

        log.info('Weather fetched', {
          colorIndex,
          source: colorIndexSource,
        });
      })
      .addCase(fetchWeather.rejected, (state, action) => {
        const nextFailure = action.payload;

        // clearWeather() invalidates ordinary stale results, but a real
        // server-directed 429/503 must still close all automatic retry paths.
        if (
          nextFailure?.requiresManualRetry &&
          (!state.failure?.requiresManualRetry ||
            nextFailure.retry.retryAtClientMs > state.failure.retry.retryAtClientMs)
        ) {
          state.failure = nextFailure;
        }

        if (state.activeManualRequestId === action.meta.requestId) {
          state.activeManualRequestId = null;
        }
        if (state.activeRequestId !== action.meta.requestId) return;
        state.loading = false;
        state.activeRequestId = null;
        if (!nextFailure) return;
        if (nextFailure.requiresManualRetry) return;
        // Once a user-visible manual gate exists, a failed manual attempt must
        // not silently reopen automatic GPS/wallet retries. The same applies
        // when a stale in-flight request established the gate.
        if (state.failure?.requiresManualRetry) return;
        state.failure = nextFailure;
        // Don't set hasFetched to true on error - allow retry
      });
  },
});

export const { clearWeather } = weatherSlice.actions;

// Selectors
export const selectWeather = (state: RootState) => ({
  colorIndex: state.weather?.colorIndex ?? null,
  colorIndexSource: state.weather?.colorIndexSource ?? null,
  loading: state.weather?.loading ?? false,
  error: state.weather?.failure?.message ?? null,
});

export const selectWeatherColorIndex = (state: RootState): number | null =>
  state.weather?.colorIndex ?? null;

export const selectWeatherLoading = (state: RootState): boolean => state.weather?.loading ?? false;

export const selectWeatherManualRetryLoading = (state: RootState): boolean =>
  (state.weather?.activeManualRequestId ?? null) !== null;

export const selectHasWeatherData = (state: RootState): boolean =>
  state.weather?.hasFetched ?? false;

export const selectWeatherError = (state: RootState): string | null =>
  state.weather?.failure?.message ?? null;

export const selectWeatherFailure = (state: RootState): ClientFailure | null =>
  state.weather?.failure ?? null;

export default weatherSlice.reducer;
