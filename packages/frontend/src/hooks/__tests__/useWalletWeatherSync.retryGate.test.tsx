import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { getAccount } from '@wagmi/core';
import { createTestStore } from '@/test-utils/createTestStore';
import { updateGpsPosition } from '@/lib/slices/sensorSlice';
import { fetchWeather } from '@/lib/slices/weatherSlice';

// `var` is intentional: Jest hoists the mock factory above module initialization.
// eslint-disable-next-line no-var
var mockIsConnected = true;
jest.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: mockIsConnected }),
}));
jest.mock('@/lib/wagmi', () => ({ config: {} }));

const { useWalletWeatherSync } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/hooks/useWalletWeatherSync') as typeof import('@/hooks/useWalletWeatherSync');
const mockedGetAccount = getAccount as jest.MockedFunction<typeof getAccount>;

type Store = ReturnType<typeof createTestStore>;
const wrapper = (store: Store) =>
  function StoreWrapper({ children }: { children: React.ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };

const gps = {
  latitude: 35,
  longitude: 139,
  accuracy: 10,
  timestamp: 1,
  source: 'auto' as const,
};

describe('useWalletWeatherSync retry gate', () => {
  beforeEach(() => {
    mockIsConnected = true;
    mockedGetAccount.mockReturnValue({ isConnected: true } as ReturnType<typeof getAccount>);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ colorIndex: 2, colorIndexSource: 'api' }),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('preserves a 429 gate across disconnect/reconnect and makes no automatic request', () => {
    const store = createTestStore();
    store.dispatch(updateGpsPosition(gps));
    const args = { lat: gps.latitude, lon: gps.longitude };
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

    const { rerender } = renderHook(() => useWalletWeatherSync(), {
      wrapper: wrapper(store),
    });

    act(() => {
      mockIsConnected = false;
      rerender();
    });
    act(() => {
      mockIsConnected = true;
      rerender();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);
  });

  it('still performs the existing one-time fetch on an ungated reconnect', async () => {
    const store = createTestStore();
    store.dispatch(updateGpsPosition(gps));
    const { rerender } = renderHook(() => useWalletWeatherSync(), {
      wrapper: wrapper(store),
    });

    act(() => {
      mockIsConnected = false;
      rerender();
    });
    act(() => {
      mockIsConnected = true;
      rerender();
    });

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  });
});
