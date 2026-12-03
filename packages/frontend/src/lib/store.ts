import { configureStore } from '@reduxjs/toolkit';
import appReducer from './slices/appSlice';
import elevationReducer from './slices/elevationSlice';
import nftMapReducer from './slices/nftMapSlice';
import nftMapCacheReducer from './slices/nftMapCacheSlice';
import sensorReducer from './slices/sensorSlice';
import signalReducer from './slices/signalSlice';
import weatherReducer from './slices/weatherSlice';
import { cacheCleanupMiddleware } from './middleware/cacheCleanupMiddleware';
import { tokenPersistMiddleware } from './middleware/tokenPersistMiddleware';
import { weatherTriggerMiddleware } from './middleware/weatherTriggerMiddleware';

export const store = configureStore({
  reducer: {
    app: appReducer,
    elevation: elevationReducer,
    nftMap: nftMapReducer,
    nftMapCache: nftMapCacheReducer,
    sensor: sensorReducer,
    signal: signalReducer,
    weather: weatherReducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware()
      .concat(cacheCleanupMiddleware)
      .concat(tokenPersistMiddleware)
      .concat(weatherTriggerMiddleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
