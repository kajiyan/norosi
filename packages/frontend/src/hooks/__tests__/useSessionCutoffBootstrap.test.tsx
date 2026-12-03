/**
 * Issue #323 Phase 2 — useSessionCutoffBootstrap: app-wide cutoff bootstrap with a
 * never-permanently-stopping backoff retry, StrictMode-safe timers, and unmount cleanup.
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import nftMapReducer, { selectSessionCutoffStatus } from '@/lib/slices/nftMapSlice';
import { useSessionCutoffBootstrap } from '@/hooks/useSessionCutoffBootstrap';

function makeStore() {
  return configureStore({ reducer: { nftMap: nftMapReducer } });
}
type Store = ReturnType<typeof makeStore>;
const wrapper =
  (store: Store) =>
  ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;

const okConfig = { ok: true, json: async () => ({ cutoffEpochSec: 5, revision: 1, updatedAt: 5 }) };

describe('useSessionCutoffBootstrap (Issue #323 Phase 2)', () => {
  const OLD = process.env.NEXT_PUBLIC_CHAIN_ID;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0); // deterministic jitter (= 0)
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002';
    fetchMock = jest.fn().mockResolvedValue(okConfig);
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  afterAll(() => {
    if (OLD === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = OLD;
  });

  it('enabled + idle → fetches /api/config once with same-origin/no-store and becomes ready', async () => {
    const store = makeStore();
    renderHook(() => useSessionCutoffBootstrap(), { wrapper: wrapper(store) });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/config',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    );
    expect(selectSessionCutoffStatus(store.getState())).toBe('ready');
  });

  it('disabled (prod / non-Amoy) → never fetches', async () => {
    process.env.NEXT_PUBLIC_CHAIN_ID = '137';
    const store = makeStore();
    renderHook(() => useSessionCutoffBootstrap(), { wrapper: wrapper(store) });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(selectSessionCutoffStatus(store.getState())).toBe('idle');
  });

  it('on error → status error, then retries after the first backoff and recovers', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 }); // first attempt fails
    const store = makeStore();
    renderHook(() => useSessionCutoffBootstrap(), { wrapper: wrapper(store) });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(selectSessionCutoffStatus(store.getState())).toBe('error');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // First backoff step is 1000ms (+0 jitter); advancing fires the retry, which now succeeds.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(selectSessionCutoffStatus(store.getState())).toBe('ready');
  });

  it('unmount cancels a pending retry timer (no fetch after unmount)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 }); // always fails → schedules retry
    const store = makeStore();
    const { unmount } = renderHook(() => useSessionCutoffBootstrap(), { wrapper: wrapper(store) });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // initial attempt (errored)
    unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // no retry fired after unmount
  });
});
