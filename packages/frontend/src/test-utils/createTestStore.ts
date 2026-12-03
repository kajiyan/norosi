import { configureStore } from '@reduxjs/toolkit';
import appReducer from '@/lib/slices/appSlice';
import elevationReducer from '@/lib/slices/elevationSlice';
import nftMapReducer from '@/lib/slices/nftMapSlice';
import nftMapCacheReducer from '@/lib/slices/nftMapCacheSlice';
import sensorReducer from '@/lib/slices/sensorSlice';
import signalReducer from '@/lib/slices/signalSlice';
import weatherReducer from '@/lib/slices/weatherSlice';
import type { RootState } from '@/lib/store';

export function createTestStore(preloadedState?: Partial<RootState>) {
  return configureStore({
    reducer: {
      app: appReducer,
      elevation: elevationReducer,
      nftMap: nftMapReducer,
      nftMapCache: nftMapCacheReducer,
      sensor: sensorReducer,
      signal: signalReducer,
      weather: weatherReducer,
    },
    preloadedState: preloadedState as Parameters<typeof configureStore>[0]['preloadedState'],
    middleware: (getDefaultMiddleware) => getDefaultMiddleware(),
  });
}
