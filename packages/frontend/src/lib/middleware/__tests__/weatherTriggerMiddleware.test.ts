import { configureStore } from '@reduxjs/toolkit';
import { waitFor } from '@testing-library/react';
import { getAccount } from '@wagmi/core';
import { weatherTriggerMiddleware } from '../weatherTriggerMiddleware';
import weatherReducer, { clearWeather, fetchWeather } from '@/lib/slices/weatherSlice';
import sensorReducer, {
  fetchCurrentLocation,
  updateGpsPosition,
  type GpsPosition,
} from '@/lib/slices/sensorSlice';

// jest.config.mjs moduleNameMapper -> src/__mocks__/wagmiCore.ts.
// The default mock exports `getAccount` returning `isConnected: false`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockedGetAccount = getAccount as jest.MockedFunction<any>;

const makeStore = () =>
  configureStore({
    reducer: { weather: weatherReducer, sensor: sensorReducer },
    middleware: (gdm) => gdm().concat(weatherTriggerMiddleware),
  });

const sampleGps: GpsPosition = {
  latitude: 35.6789,
  longitude: 139.7654,
  altitude: undefined,
  accuracy: 10,
  timestamp: 0,
  source: 'auto',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const connectedAccount: any = {
  isConnected: true,
  address: '0xabc',
  connector: { id: 'mock' },
  chain: { id: 80002 },
  status: 'connected',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const disconnectedAccount: any = {
  isConnected: false,
  address: undefined,
  connector: undefined,
  chain: undefined,
  status: 'disconnected',
};

// `utils/logger.ts` createLogger.debug/info both call `console.log(prefix, ...args)`
// (not console.debug / console.info). Spy on console.log and filter by prefix +
// optional message starts-with.
let logSpy: jest.SpyInstance;

const countLogsByPrefix = (prefix: string) =>
  logSpy.mock.calls.filter(([first]) => first === prefix).length;

const countLogsByMessage = (prefix: string, messagePrefix: string) =>
  logSpy.mock.calls.filter(
    ([prefixArg, messageArg]) =>
      prefixArg === prefix &&
      typeof messageArg === 'string' &&
      messageArg.startsWith(messagePrefix),
  ).length;

const okWeatherResponse = () => ({
  ok: true,
  json: async () => ({ colorIndex: 0, colorIndexSource: 'api' }),
});

beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  global.fetch = jest.fn().mockResolvedValue(okWeatherResponse()) as any;

  mockedGetAccount.mockReturnValue(disconnectedAccount);

  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('NOROSI_LOG_LEVEL');
  }
});

afterEach(() => {
  logSpy.mockRestore();
  jest.restoreAllMocks();
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('NOROSI_LOG_LEVEL');
  }
});

describe('weatherTriggerMiddleware', () => {
  it('passes through non-location actions without triggering fetch', () => {
    const store = makeStore();
    store.dispatch({ type: 'sensor/setViewMode', payload: 'ar' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.getState().weather.loading).toBe(false);
  });

  it('does not dispatch fetchWeather when wallet is disconnected (10 consecutive GPS updates)', () => {
    const store = makeStore();
    for (let i = 0; i < 10; i++) {
      store.dispatch(updateGpsPosition(sampleGps));
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('logs the wallet-disconnected skip at most once across N location updates (acceptance criterion ≤ 1)', () => {
    const store = makeStore();
    for (let i = 0; i < 10; i++) {
      store.dispatch(updateGpsPosition(sampleGps));
    }
    expect(countLogsByMessage('[weatherTriggerMiddleware]', 'Skipped: wallet not connected')).toBe(
      1,
    );
  });

  it('re-logs the skip exactly once on the next disconnected run after clearWeather reset', async () => {
    const store = makeStore();

    // 1) disconnected run #1
    mockedGetAccount.mockReturnValue(disconnectedAccount);
    store.dispatch(updateGpsPosition(sampleGps));

    // 2) connected run -> fetch completes, hasFetched = true
    mockedGetAccount.mockReturnValue(connectedAccount);
    store.dispatch(updateGpsPosition(sampleGps));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await waitFor(() => expect(store.getState().weather.hasFetched).toBe(true));

    // 3) wallet disconnects: useWalletWeatherSync would dispatch clearWeather().
    //    Middleware observes it and resets the one-shot flag.
    store.dispatch(clearWeather());

    // 4) disconnected run #2 -> middleware should re-log
    mockedGetAccount.mockReturnValue(disconnectedAccount);
    store.dispatch(updateGpsPosition(sampleGps));

    expect(countLogsByMessage('[weatherTriggerMiddleware]', 'Skipped: wallet not connected')).toBe(
      2,
    );
  });

  it('dispatches fetchWeather exactly once on the happy path (wallet connected + hasFetched=false)', async () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);

    store.dispatch(updateGpsPosition(sampleGps));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().weather.hasFetched).toBe(true));
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/weather',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('suppresses further fetch attempts once hasFetched=true', async () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);

    store.dispatch(updateGpsPosition(sampleGps));
    await waitFor(() => expect(store.getState().weather.hasFetched).toBe(true));
    const fetchCallsAfterFirst = (global.fetch as jest.Mock).mock.calls.length;

    // Subsequent updates should be early-returned by the hasFetched guard.
    for (let i = 0; i < 5; i++) {
      store.dispatch(updateGpsPosition(sampleGps));
    }
    expect((global.fetch as jest.Mock).mock.calls.length).toBe(fetchCallsAfterFirst);
  });

  it('suppresses automatic GPS retries before and after a manual retry deadline, including after clear', () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);
    const args = { lat: sampleGps.latitude, lon: sampleGps.longitude };

    store.dispatch(fetchWeather.pending('limited', args));
    store.dispatch(
      fetchWeather.rejected(null, 'limited', args, {
        status: 429,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        message: 'closed',
        incident: {
          source: 'server-header',
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 1,
          retryAtClientMs: 0,
          displayAtMs: 0,
        },
      }),
    );

    for (let i = 0; i < 5; i++) {
      store.dispatch(updateGpsPosition(sampleGps));
    }
    store.dispatch(clearWeather());
    for (let i = 0; i < 5; i++) {
      store.dispatch(updateGpsPosition(sampleGps));
    }

    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);
  });

  it('does not include raw coordinates in weather middleware or slice logs', async () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);

    store.dispatch(updateGpsPosition(sampleGps));
    await waitFor(() => expect(store.getState().weather.hasFetched).toBe(true));

    const serialized = JSON.stringify(logSpy.mock.calls);
    expect(serialized).not.toContain(String(sampleGps.latitude));
    expect(serialized).not.toContain(String(sampleGps.longitude));
  });

  it('skips redundant thunk dispatch attempts while loading=true (no "already loading" log)', () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);

    // Synthetically put the slice into the pending state.
    store.dispatch(
      fetchWeather.pending('test-req', {
        lat: sampleGps.latitude,
        lon: sampleGps.longitude,
      }),
    );
    expect(store.getState().weather.loading).toBe(true);

    // global.fetch was untouched by the synthetic pending; verify the middleware
    // does NOT trigger another fetch and does NOT reach the slice condition.
    store.dispatch(updateGpsPosition(sampleGps));

    expect(global.fetch).not.toHaveBeenCalled();
    expect(countLogsByMessage('[weatherSlice]', 'Skipped: already loading')).toBe(0);
  });

  it('is silent in production NODE_ENV with no NOROSI_LOG_LEVEL override', () => {
    const restore = jest.replaceProperty(process.env, 'NODE_ENV', 'production');
    try {
      const store = makeStore();
      for (let i = 0; i < 5; i++) {
        store.dispatch(updateGpsPosition(sampleGps));
      }
      expect(countLogsByPrefix('[weatherTriggerMiddleware]')).toBe(0);
    } finally {
      restore.restore();
    }
  });

  it('emits the one-shot debug log in production when NOROSI_LOG_LEVEL=debug override is set', () => {
    const restore = jest.replaceProperty(process.env, 'NODE_ENV', 'production');
    try {
      localStorage.setItem('NOROSI_LOG_LEVEL', 'debug');
      const store = makeStore();
      for (let i = 0; i < 10; i++) {
        store.dispatch(updateGpsPosition(sampleGps));
      }
      expect(
        countLogsByMessage('[weatherTriggerMiddleware]', 'Skipped: wallet not connected'),
      ).toBe(1);
    } finally {
      restore.restore();
    }
  });

  it('also triggers fetch via the fetchCurrentLocation.fulfilled path', async () => {
    const store = makeStore();
    mockedGetAccount.mockReturnValue(connectedAccount);

    store.dispatch({
      type: 'sensor/fetchCurrentLocation/fulfilled',
      payload: sampleGps,
      meta: { requestId: 'r', requestStatus: 'fulfilled', arg: undefined },
    });

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  });

  describe('after a "could not be fetched" answer', () => {
    // Every mint / relay form opening ends in this action, as do the GPS button and Retry.
    const fix = (position: GpsPosition) => fetchCurrentLocation.fulfilled(position, 'fix');
    const elsewhere: GpsPosition = { ...sampleGps, latitude: 35.1, longitude: 139.1 };

    // Stores the session's first answer as if it had arrived `ageMs` ago.
    const answered = (
      store: ReturnType<typeof makeStore>,
      colorIndexSource: 'api' | 'cache' | 'seasonal_default',
      ageMs: number,
    ) => {
      const args = { lat: sampleGps.latitude, lon: sampleGps.longitude };
      store.dispatch(fetchWeather.pending('first', args));
      store.dispatch(
        fetchWeather.fulfilled(
          {
            colorIndex: colorIndexSource === 'seasonal_default' ? 13 : 0,
            colorIndexSource,
            location: args,
            timestamp: Date.now() - ageMs,
          },
          'first',
          args,
        ),
      );
    };

    beforeEach(() => mockedGetAccount.mockReturnValue(connectedAccount));

    it('asks again with the position of a fix the user asked for', async () => {
      const store = makeStore();
      answered(store, 'seasonal_default', 60_000);

      store.dispatch(fix(elsewhere));

      await waitFor(() => expect(store.getState().weather.colorIndex).toBe(0));
      expect(global.fetch).toHaveBeenCalledTimes(1);
      const [, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(JSON.parse(init.body)).toEqual({
        latitude: elsewhere.latitude,
        longitude: elsewhere.longitude,
      });
    });

    it('asks again at most once a minute after an answer, however often the form opens', async () => {
      const store = makeStore();
      answered(store, 'seasonal_default', 60_000);
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ colorIndex: 13, colorIndexSource: 'seasonal_default' }),
      });

      for (let i = 0; i < 11; i++) {
        store.dispatch(fix(sampleGps));
        await waitFor(() => expect(store.getState().weather.loading).toBe(false));
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
      // Settled in the middleware: no thunk is dispatched only for the slice to reject it.
      expect(countLogsByMessage('[weatherSlice]', 'Skipped: already fetched')).toBe(0);
    });

    it('does not ask again on an auto-tracking update', () => {
      const store = makeStore();
      answered(store, 'seasonal_default', 60_000);

      store.dispatch(updateGpsPosition(elsewhere));

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each(['api', 'cache'] as const)('does not ask again after a real (%s) answer', (source) => {
      const store = makeStore();
      answered(store, source, 60_000);

      store.dispatch(fix(elsewhere));

      expect(global.fetch).not.toHaveBeenCalled();
      // Settled here, without a thunk dispatch for the slice's condition to reject.
      expect(countLogsByMessage('[weatherSlice]', 'Skipped: already fetched')).toBe(0);
    });
  });

  it('keeps one-shot suppression state independent between store instances', () => {
    const storeA = makeStore();
    const storeB = makeStore();

    storeA.dispatch(updateGpsPosition(sampleGps));
    storeB.dispatch(updateGpsPosition(sampleGps));

    // Each store contributes its own first-time skip log.
    expect(countLogsByMessage('[weatherTriggerMiddleware]', 'Skipped: wallet not connected')).toBe(
      2,
    );
  });
});
