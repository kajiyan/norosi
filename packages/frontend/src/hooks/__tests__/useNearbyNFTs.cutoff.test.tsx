/**
 * Issue #323 Phase 2 — useNearbyNFTs (AR) session-cutoff gating:
 * - on stg, does NOT fetch (nor mark hasFetchedRef) until the cutoff status is 'ready'
 * - once ready, fetches with sinceTime = String(cutoff)
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import type { GpsPosition } from '@/lib/slices/sensorSlice';

const mockFetchTokens = jest.fn((params: unknown) => ({
  type: 'MOCK_FETCH_TOKENS',
  payload: params,
}));
jest.mock('@/lib/slices/nftMapSlice', () => {
  const actual = jest.requireActual('@/lib/slices/nftMapSlice');
  // Preserve the async-thunk lifecycle action creators (.pending/.fulfilled/.rejected) on the
  // mock so OTHER slices (nftMapCacheSlice) that reference fetchTokensForViewport.fulfilled in
  // their extraReducers still resolve to a real action creator.
  Object.assign(mockFetchTokens, actual.fetchTokensForViewport);
  return { __esModule: true, ...actual, fetchTokensForViewport: mockFetchTokens };
});

// require() AFTER the mock: an `import` of these would be hoisted above `const mockFetchTokens`,
// running the nftMapSlice mock factory before the const initializes.
const { createTestStore } =
  require('@/test-utils/createTestStore') as typeof import('@/test-utils/createTestStore');
const { updateGpsPosition } =
  require('@/lib/slices/sensorSlice') as typeof import('@/lib/slices/sensorSlice');
const { fetchSessionCutoff } =
  require('@/lib/slices/nftMapSlice') as typeof import('@/lib/slices/nftMapSlice');
const { useNearbyNFTs } =
  require('@/hooks/useNearbyNFTs') as typeof import('@/hooks/useNearbyNFTs');

const GPS = { latitude: 35.681, longitude: 139.767 } as GpsPosition;
type Store = ReturnType<typeof createTestStore>;
const wrapper =
  (store: Store) =>
  ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;

describe('useNearbyNFTs cutoff gating (Issue #323 Phase 2)', () => {
  const OLD = process.env.NEXT_PUBLIC_CHAIN_ID;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002';
  });
  afterAll(() => {
    if (OLD === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = OLD;
  });

  it('stg: does not fetch while cutoff status !== ready (even with GPS)', async () => {
    const store = createTestStore();
    store.dispatch(updateGpsPosition(GPS)); // status stays 'idle'
    renderHook(() => useNearbyNFTs(), { wrapper: wrapper(store) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockFetchTokens).not.toHaveBeenCalled();
  });

  it('stg: once ready, fetches with sinceTime = String(cutoff)', async () => {
    const store = createTestStore();
    store.dispatch(updateGpsPosition(GPS));
    store.dispatch(
      fetchSessionCutoff.fulfilled(
        { cutoffEpochSec: 777, revision: 1, updatedAt: 777 },
        'r',
        undefined,
      ),
    );
    renderHook(() => useNearbyNFTs(), { wrapper: wrapper(store) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockFetchTokens).toHaveBeenCalledTimes(1);
    expect((mockFetchTokens.mock.calls[0][0] as { sinceTime: string }).sinceTime).toBe('777');
  });
});
