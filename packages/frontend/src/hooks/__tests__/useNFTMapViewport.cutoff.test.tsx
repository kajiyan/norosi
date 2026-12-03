/**
 * Issue #323 Phase 2 — useNFTMapViewport session-cutoff behavior:
 * - signals are fetched even while the cutoff status is 'error' (NFT reads are gated, signals
 *   are cutoff-independent — Phase 1)
 * - when the cutoff transitions to 'ready', an NFT fetch is forced for the current viewport
 * And the debounced fetch a moveend schedules is skipped if the camera is moving again by then.
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';

const mockFetchTokens = jest.fn((p: unknown) => ({ type: 'MOCK_FETCH_TOKENS', payload: p }));
const mockLoadIdb = jest.fn((p: unknown) => ({ type: 'MOCK_LOAD_IDB', payload: p }));
const mockFetchSignals = jest.fn((p: unknown) => ({ type: 'MOCK_FETCH_SIGNALS', payload: p }));

jest.mock('@/lib/slices/nftMapSlice', () => {
  const actual = jest.requireActual('@/lib/slices/nftMapSlice');
  Object.assign(mockFetchTokens, actual.fetchTokensForViewport);
  Object.assign(mockLoadIdb, actual.loadTokensFromIndexedDB);
  return {
    __esModule: true,
    ...actual,
    fetchTokensForViewport: mockFetchTokens,
    loadTokensFromIndexedDB: mockLoadIdb,
  };
});
jest.mock('@/lib/slices/signalSlice', () => {
  const actual = jest.requireActual('@/lib/slices/signalSlice');
  Object.assign(mockFetchSignals, actual.fetchSignalsForViewport);
  return { __esModule: true, ...actual, fetchSignalsForViewport: mockFetchSignals };
});
jest.mock('@/utils/h3Utils', () => {
  const actual = jest.requireActual('@/utils/h3Utils');
  return {
    __esModule: true,
    ...actual,
    hasSignificantViewportChange: () => true,
    getSignalQueryResolution: () => 'r6',
    optimizeH3Queries: () => ({ r6: ['c6'], r8: [], r10: [], r12: [], shouldRefetch: true }),
  };
});

/* eslint-disable @typescript-eslint/no-require-imports -- imports must follow hoisted Jest mocks */
const { createTestStore } =
  require('@/test-utils/createTestStore') as typeof import('@/test-utils/createTestStore');
const { fetchSessionCutoff } =
  require('@/lib/slices/nftMapSlice') as typeof import('@/lib/slices/nftMapSlice');
const { fetchSignalsForViewport } =
  require('@/lib/slices/signalSlice') as typeof import('@/lib/slices/signalSlice');
const { useNFTMapViewport } =
  require('@/hooks/useNFTMapViewport') as typeof import('@/hooks/useNFTMapViewport');
/* eslint-enable @typescript-eslint/no-require-imports */

type Store = ReturnType<typeof createTestStore>;
const wrapper = (store: Store) =>
  function StoreWrapper({ children }: { children: React.ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };

function fakeMapRef() {
  const map = {
    getBounds: () => ({
      getWest: () => 139,
      getSouth: () => 35,
      getEast: () => 140,
      getNorth: () => 36,
    }),
    getZoom: () => 8,
    on: jest.fn(),
    off: jest.fn(),
    once: jest.fn(),
    loaded: () => true,
  };
  return { current: { getMap: () => map } } as unknown as Parameters<typeof useNFTMapViewport>[0];
}

describe('useNFTMapViewport cutoff behavior (Issue #323 Phase 2)', () => {
  const OLD = process.env.NEXT_PUBLIC_CHAIN_ID;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002';
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });
  afterAll(() => {
    if (OLD === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = OLD;
  });

  it('config error: signals are fetched but NFT reads are gated off', () => {
    const store = createTestStore();
    store.dispatch(fetchSessionCutoff.rejected(new Error('down'), 'r', undefined)); // status 'error'
    const { result } = renderHook(() => useNFTMapViewport(fakeMapRef(), { enabled: true }), {
      wrapper: wrapper(store),
    });
    act(() => {
      result.current.refetchImmediate();
    });
    expect(mockFetchSignals).toHaveBeenCalled();
    expect(mockFetchTokens).not.toHaveBeenCalled();
    expect(mockLoadIdb).not.toHaveBeenCalled();
  });

  it('ready transition forces an NFT fetch with sinceTime = cutoff', () => {
    const store = createTestStore();
    renderHook(() => useNFTMapViewport(fakeMapRef(), { enabled: true }), {
      wrapper: wrapper(store),
    });
    // Not ready yet → no NFT fetch even if something triggers the callback.
    expect(mockFetchTokens).not.toHaveBeenCalled();
    // Flip to ready → the ready-transition effect forces an NFT fetch for the current viewport.
    act(() => {
      store.dispatch(
        fetchSessionCutoff.fulfilled(
          { cutoffEpochSec: 42, revision: 1, updatedAt: 42 },
          'r',
          undefined,
        ),
      );
    });
    expect(mockFetchTokens).toHaveBeenCalled();
    const lastArg = mockFetchTokens.mock.calls[mockFetchTokens.mock.calls.length - 1][0] as {
      sinceTime: string;
    };
    expect(lastArg.sinceTime).toBe('42');
  });

  it('keeps NFT viewport work active but records and suppresses signals I/O behind a manual gate', () => {
    const store = createTestStore();
    const args = { h3Cells: ['old'], resolution: 'r6' as const };
    store.dispatch(fetchSignalsForViewport.pending('limited', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'limited', args, {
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
    mockFetchSignals.mockClear();

    const { result } = renderHook(() => useNFTMapViewport(fakeMapRef(), { enabled: true }), {
      wrapper: wrapper(store),
    });
    act(() => {
      result.current.refetchImmediate();
    });

    // Expiry alone never restarts a synchronized client burst.
    expect(mockFetchSignals).not.toHaveBeenCalled();
    expect(store.getState().signal.latestViewportRequest).toEqual({
      h3Cells: ['c6'],
      resolution: 'r6',
    });
  });

  it('does not include raw viewport bounds in client logs', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const store = createTestStore();
    const { result } = renderHook(() => useNFTMapViewport(fakeMapRef(), { enabled: true }), {
      wrapper: wrapper(store),
    });

    act(() => {
      result.current.refetchImmediate();
    });

    const serialized = JSON.stringify(log.mock.calls);
    for (const coordinate of ['139', '140', '35', '36']) {
      expect(serialized).not.toContain(coordinate);
    }
    log.mockRestore();
  });
});

describe('useNFTMapViewport debounced fetch while the camera moves', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('skips a fetch that comes due mid-move and fetches when that move ends', () => {
    let moving = false;
    const handlers: Record<string, () => void> = {};
    const getBounds = jest.fn(() => ({
      getWest: () => 139,
      getSouth: () => 35,
      getEast: () => 140,
      getNorth: () => 36,
    }));
    const map = {
      getBounds,
      getZoom: () => 8,
      isMoving: () => moving,
      on: (type: string, fn: () => void) => {
        handlers[type] = fn;
      },
      off: jest.fn(),
      once: jest.fn(),
      loaded: () => false, // no initial load fetch: only the debounced path reads the viewport
    };
    const mapRef = { current: { getMap: () => map } } as unknown as Parameters<
      typeof useNFTMapViewport
    >[0];
    renderHook(() => useNFTMapViewport(mapRef, { enabled: true }), {
      wrapper: wrapper(createTestStore()),
    });

    // A stopped flight's moveend, with the flight that replaced it still under way
    moving = true;
    act(() => {
      handlers.moveend();
      jest.advanceTimersByTime(300);
    });
    expect(getBounds).not.toHaveBeenCalled();

    // That flight lands: its own moveend fetches for where the map stopped
    moving = false;
    act(() => {
      handlers.moveend();
      jest.advanceTimersByTime(300);
    });
    expect(getBounds).toHaveBeenCalledTimes(1);
  });
});
