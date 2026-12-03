import { createSlice, createAsyncThunk, createSelector, PayloadAction } from '@reduxjs/toolkit';
import type { Signal } from '@/types';
import type { RootState } from '@/lib/store';
import type { ProcessedToken } from '@/types/mapTypes';
import { signalToProcessedToken } from '@/utils/mapDataTransform';
import { createNetworkFailure, parseClientFailure, type ClientFailure } from '@/lib/api/retryIssue';
import { CLIENT_READ_REQUEST_TIMEOUT_MS, createBoundedAbortSignal } from '@/lib/api/boundedAbort';

export interface SignalViewportRequest {
  h3Cells: string[];
  resolution: 'r6' | 'r8';
}

export interface FetchSignalsParams extends SignalViewportRequest {
  /** Only the persistent retry banner may opt into a gated retry. */
  manualRetry?: true;
  /** Deadline of the exact gate acknowledged by the user's retry click. */
  acknowledgedRetryAtClientMs?: number;
}

export interface SignalState {
  signals: Record<string, Signal>;
  loading: boolean;
  failure: ClientFailure | null;
  lastFetchTime: number;
  latestViewportRequest: SignalViewportRequest | null;
  activeRequestId: string | null;
  activeManualRequestId: string | null;
}

const initialState: SignalState = {
  signals: {},
  loading: false,
  failure: null,
  lastFetchTime: 0,
  latestViewportRequest: null,
  activeRequestId: null,
  activeManualRequestId: null,
};

const SIGNAL_FAILURE_MESSAGE =
  'Map updates are temporarily unavailable. Please try again when the retry button is enabled.';

/**
 * Fetch signals for the current viewport from the API
 */
export const fetchSignalsForViewport = createAsyncThunk<
  Signal[],
  FetchSignalsParams,
  { state: RootState; rejectValue: ClientFailure }
>(
  'signal/fetchSignalsForViewport',
  async ({ h3Cells, resolution }, { rejectWithValue, signal }) => {
    const boundedAbort = createBoundedAbortSignal(signal, CLIENT_READ_REQUEST_TIMEOUT_MS);
    try {
      const params = new URLSearchParams({
        h3Cells: h3Cells.join(','),
        resolution,
      });
      const response = await fetch(`/api/signals?${params}`, {
        signal: boundedAbort.signal,
      });

      if (!response.ok) {
        return rejectWithValue(
          await parseClientFailure(response, {
            fallbackMessage: SIGNAL_FAILURE_MESSAGE,
            maxRetryAfterSeconds: 60,
            fallbackRetryAfterSeconds: 60,
          }),
        );
      }

      const data = (await response.json()) as { signals: Signal[] };
      return data.signals as Signal[];
    } catch {
      return rejectWithValue(createNetworkFailure(SIGNAL_FAILURE_MESSAGE));
    } finally {
      boundedAbort.cleanup();
    }
  },
  {
    condition: (arg, { getState }) => {
      const signal = getState().signal;
      const failure = signal?.failure;
      const acknowledgesCurrentGate =
        arg.manualRetry &&
        failure?.requiresManualRetry &&
        arg.acknowledgedRetryAtClientMs === failure.retry.retryAtClientMs;

      if (failure?.requiresManualRetry) {
        if (!acknowledgesCurrentGate) return false;
        if (Date.now() < failure.retry.retryAtClientMs) return false;
      } else if (arg.manualRetry) {
        return false;
      }

      // Preserve existing concurrent viewport reads, but make a retry-button
      // double click a single request. A hung automatic request must not block
      // the only explicit recovery path after another request raised a gate.
      if (arg.manualRetry && (signal?.activeManualRequestId ?? null) !== null) return false;
      return true;
    },
  },
);

const signalSlice = createSlice({
  name: 'signal',
  initialState,
  reducers: {
    /** Optimistic insert after successful POST */
    insertSignal(state, action: PayloadAction<Signal>) {
      state.signals[action.payload.signalId] = action.payload;
    },

    /** Remove expired signals from client state */
    removeExpiredSignals(state) {
      const now = Math.floor(Date.now() / 1000);
      for (const [id, signal] of Object.entries(state.signals)) {
        if (signal.expiresAt <= now) {
          delete state.signals[id];
        }
      }
    },

    /** Clear all signals */
    clearSignals(state) {
      state.signals = {};
      state.loading = false;
      state.activeRequestId = null;
      state.activeManualRequestId = null;
    },

    /** Record viewport intent even while a server-directed retry gate blocks I/O. */
    recordSignalViewportRequest(state, action: PayloadAction<SignalViewportRequest>) {
      state.latestViewportRequest = {
        h3Cells: [...action.payload.h3Cells],
        resolution: action.payload.resolution,
      };
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchSignalsForViewport.pending, (state, action) => {
        state.loading = true;
        state.activeRequestId = action.meta.requestId;
        if (action.meta.arg.manualRetry) {
          state.activeManualRequestId = action.meta.requestId;
        }
        if (!action.meta.arg.manualRetry) {
          state.failure = null;
        }
      })
      .addCase(fetchSignalsForViewport.fulfilled, (state, action) => {
        if (state.activeManualRequestId === action.meta.requestId) {
          state.activeManualRequestId = null;
        }
        if (state.activeRequestId !== action.meta.requestId) return;
        state.loading = false;
        state.activeRequestId = null;
        state.lastFetchTime = Date.now();
        // Clear only the exact gate acknowledged by this manual attempt. A
        // newer 429/503 observed while it was in flight remains authoritative.
        const acknowledgesCurrentGate =
          action.meta.arg.manualRetry &&
          state.failure?.requiresManualRetry &&
          action.meta.arg.acknowledgedRetryAtClientMs === state.failure.retry.retryAtClientMs;
        if (!state.failure?.requiresManualRetry || acknowledgesCurrentGate) {
          state.failure = null;
        }

        // Merge fetched signals into state
        for (const signal of action.payload) {
          state.signals[signal.signalId] = signal;
        }
      })
      .addCase(fetchSignalsForViewport.rejected, (state, action) => {
        const nextFailure = action.payload;

        // Concurrent GETs and clearSignals() can make a response stale. A
        // stale success/error must not overwrite current state, but a real
        // 429/503 is still authoritative for all subsequent automatic reads.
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

        // Once any in-flight request observes a server-directed gate, neither
        // an older automatic success nor a generic failure may reopen reads.
        if (state.failure?.requiresManualRetry) return;
        state.failure = nextFailure;
      });
  },
});

export const { insertSignal, removeExpiredSignals, clearSignals, recordSignalViewportRequest } =
  signalSlice.actions;

// Selectors
export const selectAllSignals = (state: RootState) => state.signal.signals;
export const selectSignalLoading = (state: RootState) => state.signal.loading;
export const selectSignalManualRetryLoading = (state: RootState): boolean =>
  (state.signal?.activeManualRequestId ?? null) !== null;
export const selectSignalFailure = (state: RootState): ClientFailure | null =>
  state.signal?.failure ?? null;
export const selectLatestSignalRequest = (state: RootState): SignalViewportRequest | null =>
  state.signal?.latestViewportRequest ?? null;

/**
 * Select non-expired signals. Memoized by signals map reference — expired
 * signals may linger until the next state change (cleaned up by useSignalCleanup
 * every 5 minutes). This trade-off avoids creating a new array on every render.
 */
export const selectVisibleSignals = createSelector([selectAllSignals], (signals) => {
  const now = Math.floor(Date.now() / 1000);
  const result: Signal[] = [];
  for (const signal of Object.values(signals)) {
    if (signal.expiresAt > now) {
      result.push(signal);
    }
  }
  return result;
});

/** Select the currently selected signal as a ProcessedToken (if selected item is a signal) */
export const selectProcessedSelectedSignal = createSelector(
  [selectAllSignals, (state: RootState) => state.nftMap.selectedTokenId],
  (signals, selectedTokenId): ProcessedToken | null => {
    if (!selectedTokenId || !selectedTokenId.startsWith('sig_')) return null;
    // Direct lookup by signalId key (O(1) instead of O(n))
    const signal = signals[selectedTokenId];
    if (!signal) return null;
    return signalToProcessedToken(signal);
  },
);

export default signalSlice.reducer;
