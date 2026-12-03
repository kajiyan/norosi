import { Middleware, isAction } from '@reduxjs/toolkit';
import { getAccount } from '@wagmi/core';
import { createLogger } from '@/utils/logger';
import { clearWeather, fetchWeather, isWeatherRefreshDue } from '../slices/weatherSlice';
import type { GpsPosition } from '../slices/sensorSlice';
import type { RootState } from '../store';
import { config } from '../wagmi';

/**
 * Check if we're in a browser environment
 */
const isBrowser = typeof window !== 'undefined';

/**
 * Middleware to automatically trigger weather fetch on first location acquisition.
 *
 * Triggers on:
 * 1. fetchCurrentLocation.fulfilled - when location is manually fetched
 * 2. sensor/updateGpsPosition - when location is updated from auto-tracking
 *
 * Weather fetch is only triggered once per session (controlled by weatherSlice.hasFetched),
 * except after a "could not be fetched" answer: trigger 1 then asks again with its fresh
 * position once that answer is a minute old (FetchWeatherParams.refresh). Every mint / relay form
 * opening fetches the location, as do the map's GPS button and Retry. Trigger 2 (AR
 * auto-tracking) never asks again.
 */
export const weatherTriggerMiddleware: Middleware = (store) => {
  // Only run in browser environment
  if (!isBrowser) {
    return (next) => (action) => next(action);
  }

  const log = createLogger('weatherTriggerMiddleware');

  // One-shot suppression flag for the wallet-not-connected log. Observed only
  // along the location-update code path (and reset when useWalletWeatherSync
  // dispatches clearWeather on disconnect). Closure-scoped (per-store-instance)
  // so HMR / Jest test stores each get a fresh state.
  let lastIsConnected: boolean | null = null;

  return (next) => (action) => {
    const result = next(action);

    if (!isAction(action)) return result;

    // Reset one-shot flag when wallet disconnects via useWalletWeatherSync ->
    // clearWeather, so the next disconnected location update re-logs.
    if (action.type === clearWeather.type) {
      lastIsConnected = null;
      return result;
    }

    const isLocationUpdate =
      action.type === 'sensor/fetchCurrentLocation/fulfilled' ||
      action.type === 'sensor/updateGpsPosition';

    if (!isLocationUpdate) return result;

    const state = store.getState() as RootState;
    const refresh =
      action.type === 'sensor/fetchCurrentLocation/fulfilled' && isWeatherRefreshDue(state.weather);

    // Skip when weather has been fetched OR is currently being fetched.
    // The loading guard prevents the redundant thunk dispatch attempts that
    // the slice condition would otherwise have to reject one-by-one.
    if ((state.weather?.hasFetched && !refresh) || state.weather?.loading) {
      return result;
    }

    // A 429/503 gate is released only by an explicit banner retry. Keep
    // suppressing automatic location triggers even after the countdown ends.
    if (state.weather?.failure?.requiresManualRetry) {
      return result;
    }

    const account = getAccount(config);
    if (!account.isConnected) {
      if (lastIsConnected !== false) {
        log.debug('Skipped: wallet not connected (suppressing further skip logs until reconnect)');
      }
      lastIsConnected = false;
      return result;
    }

    lastIsConnected = true;

    const payload = (action as unknown as { payload: GpsPosition }).payload;
    const lat = payload?.latitude;
    const lon = payload?.longitude;

    if (lat !== undefined && lon !== undefined) {
      log.info('Location acquired, triggering weather fetch');

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      store.dispatch(fetchWeather(refresh ? { lat, lon, refresh } : { lat, lon }) as any);
    }

    return result;
  };
};
