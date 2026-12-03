import {
  createSlice,
  createAsyncThunk,
  PayloadAction,
  createSelector,
  original,
  type ThunkAction,
  type Action,
} from '@reduxjs/toolkit';
import { Token } from '@/types/index';
import type { ProcessedToken } from '@/types/mapTypes';
import { hasPlaceholderTree, type TreeSelectionTarget } from '@/utils/treeSelection';
import { processTokenData } from '@/utils/mapDataTransform';
import { tokenCacheDB } from '@/lib/db/tokenCacheDB';
import { isCutoffEnabled } from '@/lib/session/cutoffConfig';
import { createLogger } from '@/utils/logger';

const log = createLogger('nftMap');

export interface MapViewport {
  bounds: [number, number, number, number]; // [west, south, east, north]
  zoom: number;
  center: [number, number]; // [lng, lat]
}

export interface NFTMapState {
  tokens: Record<string, Token>;
  visibleTokenIds: string[];
  viewport: MapViewport | null;
  loading: boolean;
  error: string | null;
  lastFetchTime: number;
  h3Cells: {
    r6: string[];
    r8: string[];
    r10: string[];
    r12: string[];
  };

  // UI state for selected token (NFT detail panel)
  selectedTokenId: string | null;

  // Tree highlight state
  selectedTreeId: string | null;
  selectedTreeTokenIds: string[];
  /**
   * The tree fetch allowed to set the highlight: a later tap or clear wins over one still in
   * flight. null while nothing is in flight.
   */
  treeSelectionRequestId: string | null;

  // Issue #323 Phase 2: venue NFT-map session cutoff (stg only). cutoff = 0 means "unset"
  // (show all). status distinguishes idle/loading/ready/error so a config-fetch failure
  // keeps NFTs HIDDEN (fail-closed) rather than falling back to showing all.
  sessionCutoffEpochSec: number;
  sessionCutoffStatus: 'idle' | 'loading' | 'ready' | 'error';
  sessionCutoffRevision: number;
  sessionCutoffUpdatedAt: number;
}

const initialState: NFTMapState = {
  tokens: {},
  visibleTokenIds: [],
  viewport: null,
  loading: false,
  error: null,
  lastFetchTime: 0,
  h3Cells: {
    r6: [],
    r8: [],
    r10: [],
    r12: [],
  },

  // UI state for selected token (NFT detail panel)
  selectedTokenId: null,

  // Tree highlight state
  selectedTreeId: null,
  selectedTreeTokenIds: [],
  treeSelectionRequestId: null,

  // Issue #323 Phase 2: session cutoff (idle until bootstrap fetches it on stg).
  sessionCutoffEpochSec: 0,
  sessionCutoffStatus: 'idle',
  sessionCutoffRevision: 0,
  sessionCutoffUpdatedAt: 0,
};

interface FetchTokensParams {
  h3Cells: {
    r6: string[];
    r8: string[];
    r10: string[];
    r12: string[];
  };
  viewport: MapViewport;
  // Issue #323 Phase 2: session cutoff as a BigInt string (unix seconds). '0' (default) is a
  // no-op (createdAt_gte:"0" matches all) — used by AR / prod / pre-session. The Map viewport
  // hook passes the real cutoff; AR passes it too (both filtered per plan).
  sinceTime?: string;
}

/**
 * Load tokens from IndexedDB for offline-first loading
 * This is called before fetching from network to provide instant feedback
 */
export const loadTokensFromIndexedDB = createAsyncThunk(
  'nftMap/loadTokensFromIndexedDB',
  async (
    { h3Cells }: { h3Cells: { r6: string[]; r8: string[]; r10: string[]; r12: string[] } },
    { rejectWithValue },
  ) => {
    try {
      // Try to load from IndexedDB using H3 cells
      const tokens = await tokenCacheDB.getTokensByH3Cells(
        [...h3Cells.r6, ...h3Cells.r8, ...h3Cells.r10, ...h3Cells.r12],
        'r8', // Use r8 as default resolution for balance
      );

      log.debug(`[loadTokensFromIndexedDB] Loaded ${tokens.length} tokens from IndexedDB`);

      return { tokens };
    } catch (error) {
      log.error('Error loading tokens from IndexedDB:', error);
      return rejectWithValue((error as Error).message || 'Failed to load from IndexedDB');
    }
  },
);

/**
 * Clean up old tokens from IndexedDB
 */
export const cleanupIndexedDB = createAsyncThunk(
  'nftMap/cleanupIndexedDB',
  async (_, { rejectWithValue }) => {
    try {
      const deletedCount = await tokenCacheDB.cleanup(); // Default: 7 days
      log.debug(`[cleanupIndexedDB] Cleaned up ${deletedCount} old tokens`);

      return { deletedCount };
    } catch (error) {
      log.error('Error cleaning up IndexedDB:', error);
      return rejectWithValue((error as Error).message || 'Failed to cleanup IndexedDB');
    }
  },
);

export interface SessionCutoffResponse {
  cutoffEpochSec: number;
  revision: number;
  updatedAt: number;
}

/**
 * Issue #323 Phase 2: fetch the global venue session cutoff from `/api/config`.
 * Dispatched by `useSessionCutoffBootstrap` on stg only (`isCutoffEnabled()`).
 *
 * fail-closed: on ANY failure (network / 503 / malformed) the thunk rejects → status
 * becomes 'error' and the stored cutoff is left unchanged. `selectSessionVisibleTokens`
 * then keeps NFTs hidden and the bootstrap retries — it must never fall back to "show all".
 * `credentials: 'same-origin'` keeps the browser's cached Basic-auth header on the stg
 * edge (stg sits behind HTTP Basic auth).
 */
export const fetchSessionCutoff = createAsyncThunk<
  SessionCutoffResponse,
  void,
  { rejectValue: string }
>(
  'nftMap/fetchSessionCutoff',
  async (_arg, { rejectWithValue }) => {
    try {
      const res = await fetch('/api/config', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) return rejectWithValue(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<SessionCutoffResponse>;
      const { cutoffEpochSec, revision, updatedAt } = data;
      const valid = [cutoffEpochSec, revision, updatedAt].every(
        (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
      );
      if (!valid) return rejectWithValue('malformed config response');
      return { cutoffEpochSec, revision, updatedAt } as SessionCutoffResponse;
    } catch (error) {
      return rejectWithValue((error as Error).message || 'config fetch failed');
    }
  },
  {
    // Avoid duplicate in-flight fetches — the bootstrap may fire from both Map and AR.
    condition: (_arg, { getState }) => {
      const { nftMap } = getState() as { nftMap: NFTMapState };
      return nftMap.sessionCutoffStatus !== 'loading';
    },
  },
);

export const fetchTokensForViewport = createAsyncThunk(
  'nftMap/fetchTokensForViewport',
  async (
    { h3Cells, viewport, sinceTime = '0' }: FetchTokensParams,
    { signal, rejectWithValue },
  ) => {
    try {
      const currentTime = Date.now();

      // Validate H3 cells are not empty before querying
      const hasValidCells =
        h3Cells.r6.length > 0 ||
        h3Cells.r8.length > 0 ||
        h3Cells.r10.length > 0 ||
        h3Cells.r12.length > 0;
      if (!hasValidCells) {
        log.warn('No H3 cells generated for viewport - skipping fetch');
        return { tokens: [], h3Cells, viewport, fetchTime: currentTime };
      }

      const { apolloClient } = await import('@/lib/graphql/client');
      const { getH3QueryForZoom } = await import('@/lib/graphql/queries');

      // Get zoom-adaptive query configuration
      const queryConfig = getH3QueryForZoom(viewport.zoom);
      const variables = queryConfig.getVariables(h3Cells, sinceTime);

      // Calculate total cells being sent
      const totalCells =
        h3Cells.r6.length + h3Cells.r8.length + h3Cells.r10.length + h3Cells.r12.length;

      // Enhanced logging: show zoom-adaptive query selection
      log.debug('🔍 Zoom-adaptive query:', {
        zoom: viewport.zoom,
        queryType:
          viewport.zoom < 10 ? 'LOW_ZOOM' : viewport.zoom < 14 ? 'MEDIUM_ZOOM' : 'HIGH_ZOOM',
        resolutions: queryConfig.resolutionAliases,
        cellCounts: {
          r6: h3Cells.r6.length,
          r8: h3Cells.r8.length,
          r10: h3Cells.r10.length,
          r12: h3Cells.r12.length,
          total: totalCells,
        },
      });

      const result = await apolloClient.query<Record<string, Token[]>>({
        query: queryConfig.query,
        variables,
        fetchPolicy: 'network-only', // Always fetch fresh data for viewport queries
        context: { signal },
      });

      // Debug logging
      log.debug('GraphQL query result:', {
        hasData: !!result.data,
        dataKeys: result.data ? Object.keys(result.data) : [],
      });

      // Handle undefined or null data (e.g., when Subgraph is not deployed or has no tokens)
      if (!result.data) {
        log.warn(
          'GraphQL query returned no data - Subgraph may not be deployed or has no indexed tokens yet',
        );
        return {
          tokens: [],
          h3Cells,
          viewport,
          fetchTime: currentTime,
        };
      }

      // Collect tokens from all returned resolution aliases
      const data = result.data as Record<string, Token[] | undefined>;
      const allTokens: Token[] = [];

      for (const alias of queryConfig.resolutionAliases) {
        const tokens = data[alias];
        if (tokens && Array.isArray(tokens)) {
          allTokens.push(...tokens);
        }
      }

      // Log token counts per resolution
      const tokenCounts: Record<string, number> = {};
      for (const alias of queryConfig.resolutionAliases) {
        tokenCounts[alias] = data[alias]?.length || 0;
      }

      log.debug('Token fetch result:', {
        ...tokenCounts,
        totalTokens: allTokens.length,
      });

      const uniqueTokens = allTokens.reduce(
        (acc, token) => {
          if (!acc[token.id]) {
            acc[token.id] = token;
          }
          return acc;
        },
        {} as Record<string, Token>,
      );

      return {
        tokens: Object.values(uniqueTokens),
        h3Cells,
        viewport,
        fetchTime: currentTime,
      };
    } catch (error) {
      if (signal?.aborted) {
        return rejectWithValue('Request was aborted');
      }
      log.error('Error fetching tokens for viewport:', error);
      return rejectWithValue((error as Error).message || 'Failed to fetch tokens');
    }
  },
  {
    condition: ({ h3Cells }, { getState }) => {
      try {
        const { nftMap } = getState() as { nftMap: NFTMapState };
        const currentTime = Date.now();

        log.debug('Condition check started', {
          loading: nftMap.loading,
          lastFetchTime: nftMap.lastFetchTime,
          currentH3Cells: {
            r6: nftMap.h3Cells.r6.length,
            r8: nftMap.h3Cells.r8.length,
            r10: nftMap.h3Cells.r10.length,
            r12: nftMap.h3Cells.r12.length,
          },
          newH3Cells: {
            r6: h3Cells.r6.length,
            r8: h3Cells.r8.length,
            r10: h3Cells.r10.length,
            r12: h3Cells.r12.length,
          },
        });

        // STEP 1: Check if H3 cells have changed (different geographic area)
        // IMPORTANT: Create copies before sorting to avoid mutating Redux state
        const hasNewCells =
          JSON.stringify([...h3Cells.r6].sort()) !==
            JSON.stringify([...nftMap.h3Cells.r6].sort()) ||
          JSON.stringify([...h3Cells.r8].sort()) !==
            JSON.stringify([...nftMap.h3Cells.r8].sort()) ||
          JSON.stringify([...h3Cells.r10].sort()) !==
            JSON.stringify([...nftMap.h3Cells.r10].sort()) ||
          JSON.stringify([...h3Cells.r12].sort()) !==
            JSON.stringify([...nftMap.h3Cells.r12].sort());

        log.debug('H3 cells comparison:', {
          hasNewCells,
          r6Match:
            JSON.stringify([...h3Cells.r6].sort()) ===
            JSON.stringify([...nftMap.h3Cells.r6].sort()),
          r8Match:
            JSON.stringify([...h3Cells.r8].sort()) ===
            JSON.stringify([...nftMap.h3Cells.r8].sort()),
          r10Match:
            JSON.stringify([...h3Cells.r10].sort()) ===
            JSON.stringify([...nftMap.h3Cells.r10].sort()),
          r12Match:
            JSON.stringify([...h3Cells.r12].sort()) ===
            JSON.stringify([...nftMap.h3Cells.r12].sort()),
        });

        // If H3 cells haven't changed, skip (same area)
        if (!hasNewCells) {
          log.debug('❌ NFT fetch skipped: no new H3 cells (same area)');
          return false;
        }

        // STEP 2: For different area, allow fetch even if loading
        // This will abort the previous fetch via createAsyncThunk's built-in abort
        if (nftMap.loading) {
          log.debug('✅ NFT fetch proceeding: new area detected, will abort previous fetch');
          return true;
        }

        // STEP 3: Time-based debounce (only for non-loading state)
        const DEBOUNCE_THRESHOLD = 500;
        const timeSinceLastFetch = currentTime - nftMap.lastFetchTime;
        if (timeSinceLastFetch < DEBOUNCE_THRESHOLD) {
          log.debug(`❌ NFT fetch debounced: ${timeSinceLastFetch}ms < ${DEBOUNCE_THRESHOLD}ms`);
          return false;
        }

        log.debug('✅ NFT fetch proceeding: conditions met');
        return true;
      } catch (error) {
        log.error('❌ Error in condition check:', error);
        return false;
      }
    },
    // Explicitly disable condition-based rejections to prevent undefined payload issues
    dispatchConditionRejection: false,
  },
);

/**
 * Fetch all tokens in a tree for visual highlighting on map.
 * Merges tree tokens into Redux state so connection lines can be calculated.
 * Given a `rootId` instead of a tree (a temporary signal whose root NFT isn't on the map),
 * the subgraph resolves that NFT's tree first.
 */
export const fetchTreeTokensForSelection = createAsyncThunk(
  'nftMap/fetchTreeTokensForSelection',
  async (target: TreeSelectionTarget, { signal }) => {
    const { apolloClient } = await import('@/lib/graphql/client');
    const { GET_TREE_TOKENS, GET_TOKEN_TREE_ID } = await import('@/lib/graphql/queries');

    let treeId: string;
    if ('treeId' in target) {
      treeId = target.treeId;
    } else {
      const { data: root } = await apolloClient.query<{ token: { treeId: string } | null }>({
        query: GET_TOKEN_TREE_ID,
        variables: { id: target.rootId },
        // Not cached: a not-yet-indexed NFT answers null, which must not stick for the session
        fetchPolicy: 'network-only',
        context: { signal },
      });
      if (!root?.token) throw new Error(`Root token ${target.rootId} not found`);
      treeId = String(root.token.treeId);
    }

    const { data } = await apolloClient.query<{ treeTokens?: Token[] }>({
      query: GET_TREE_TOKENS,
      variables: { treeId: parseInt(treeId) },
      fetchPolicy: 'cache-first',
      context: { signal },
    });

    const tokens = data?.treeTokens ?? [];
    return { tokens, treeId };
  },
);

const nftMapSlice = createSlice({
  name: 'nftMap',
  initialState,
  reducers: {
    updateViewport: (state, action: PayloadAction<MapViewport>) => {
      state.viewport = action.payload;
    },

    /**
     * Insert a newly minted token into the store immediately.
     * This provides instant feedback after minting without waiting for subgraph sync.
     */
    insertMintedToken: (state, action: PayloadAction<Token>) => {
      const token = action.payload;

      // Add token to the store
      state.tokens[token.id] = token;

      // Add to visible tokens if not already present
      if (!state.visibleTokenIds.includes(token.id)) {
        state.visibleTokenIds.push(token.id);
      }

      log.debug('Inserted minted token:', {
        tokenId: token.id,
        coordinates: { lat: token.latitude, lon: token.longitude },
      });

      // NOTE: Token persistence to IndexedDB is handled by tokenPersistMiddleware
      // NOTE: Cache metadata (timestamps, H3 cells) tracked by nftMapCacheSlice via extraReducers
    },

    /**
     * Set the selected token for the NFT detail panel.
     * Pass null to close the panel.
     */
    setSelectedToken: (state, action: PayloadAction<string | null>) => {
      state.selectedTokenId = action.payload;
    },

    clearTreeSelection: (state) => {
      state.selectedTreeId = null;
      state.selectedTreeTokenIds = [];
      state.treeSelectionRequestId = null; // a fetch still in flight may not bring it back
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTokensForViewport.pending, (state, action) => {
        state.loading = true;
        state.error = null;
        state.viewport = action.meta.arg.viewport;
        state.h3Cells = action.meta.arg.h3Cells;
      })
      .addCase(fetchTokensForViewport.fulfilled, (state, action) => {
        const { tokens, h3Cells, viewport, fetchTime } = action.payload;

        state.loading = false;
        state.error = null;
        state.lastFetchTime = fetchTime;
        state.viewport = viewport;
        state.h3Cells = h3Cells;

        // Store tokens (cache metadata tracked by nftMapCacheSlice via extraReducers)
        tokens.forEach((token: Token) => {
          state.tokens[token.id] = token;
        });

        const tokenIds = tokens.map((token: Token) => token.id);
        const uniqueVisibleIds = Array.from(new Set([...state.visibleTokenIds, ...tokenIds]));
        state.visibleTokenIds = uniqueVisibleIds;

        // NOTE: Token persistence to IndexedDB is handled by tokenPersistMiddleware
        // NOTE: Cleanup will be triggered by cacheCleanupMiddleware
      })
      .addCase(fetchTokensForViewport.rejected, (state, action) => {
        state.loading = false;

        // Handle condition-based rejections (payload is undefined)
        if (action.payload === undefined) {
          // This is a condition-based rejection (loading, debounced, or no new cells)
          state.error = null;
          log.debug('NFT fetch skipped due to condition check');
          return;
        }

        // Handle explicit rejections with payload
        const isSystemMessage =
          action.payload === 'Request was aborted' ||
          (typeof action.payload === 'string' && action.payload.includes('aborted'));

        if (!isSystemMessage) {
          state.error = (action.payload as string) || 'Failed to fetch tokens';
          log.error('NFT fetch error:', action.payload);
        } else {
          state.error = null;
          log.debug('NFT fetch system message (ignored):', action.payload);
        }
      })
      // IndexedDB loading (offline-first)
      .addCase(loadTokensFromIndexedDB.pending, () => {
        log.debug('[loadTokensFromIndexedDB] Loading tokens from IndexedDB...');
      })
      .addCase(loadTokensFromIndexedDB.fulfilled, (state, action) => {
        const { tokens } = action.payload;

        // Load tokens from IndexedDB into Redux state
        tokens.forEach((token: Token) => {
          // Only add if not already present (don't overwrite fresher data)
          if (!state.tokens[token.id]) {
            state.tokens[token.id] = token;
          }
        });

        const tokenIds = tokens.map((token: Token) => token.id);
        const uniqueVisibleIds = Array.from(new Set([...state.visibleTokenIds, ...tokenIds]));
        state.visibleTokenIds = uniqueVisibleIds;

        log.debug(`[loadTokensFromIndexedDB] Loaded ${tokens.length} tokens from IndexedDB`);
      })
      .addCase(loadTokensFromIndexedDB.rejected, (_state, action) => {
        log.warn('[loadTokensFromIndexedDB] Failed to load from IndexedDB:', action.payload);
        // Don't set error state - this is a background operation
      })
      // Issue #323 Phase 2: session cutoff bootstrap (stg only)
      .addCase(fetchSessionCutoff.pending, (state) => {
        state.sessionCutoffStatus = 'loading';
      })
      .addCase(fetchSessionCutoff.fulfilled, (state, action) => {
        state.sessionCutoffEpochSec = action.payload.cutoffEpochSec;
        state.sessionCutoffRevision = action.payload.revision;
        state.sessionCutoffUpdatedAt = action.payload.updatedAt;
        state.sessionCutoffStatus = 'ready';
      })
      .addCase(fetchSessionCutoff.rejected, (state) => {
        // fail-closed: leave cutoff unchanged; selector keeps NFTs hidden; bootstrap retries.
        state.sessionCutoffStatus = 'error';
      })
      // IndexedDB cleanup
      .addCase(cleanupIndexedDB.fulfilled, (_state, action) => {
        const { deletedCount } = action.payload;
        log.debug(`[cleanupIndexedDB] Cleaned up ${deletedCount} old tokens from IndexedDB`);
      })
      .addCase(cleanupIndexedDB.rejected, (_state, action) => {
        log.error('[cleanupIndexedDB] Failed to cleanup IndexedDB:', action.payload);
      })
      // Tree token fetch for highlight
      .addCase(fetchTreeTokensForSelection.pending, (state, action) => {
        state.treeSelectionRequestId = action.meta.requestId;
      })
      .addCase(fetchTreeTokensForSelection.fulfilled, (state, action) => {
        const { tokens, treeId } = action.payload;

        // Merge tree tokens into store (don't overwrite existing fresher data)
        // Cache metadata tracked by nftMapCacheSlice via extraReducers
        tokens.forEach((token: Token) => {
          if (!state.tokens[token.id]) {
            state.tokens[token.id] = token;
          }
        });

        // Only the latest request sets the highlight: a tap or clear that came after this
        // fetch started has already decided what is selected. Its tokens are still merged.
        if (action.meta.requestId === state.treeSelectionRequestId) {
          state.selectedTreeId = treeId;
          // The fetched NFTs plus the loaded ones of the tree: the result can be a cached one
          // from before this session minted into the tree (the links are filtered by treeId,
          // so membership must agree with them). A placeholder '0' is not tree 0. Read from
          // the base state: the just-merged tokens are the fetched ones.
          const loaded = Object.values(original(state.tokens) ?? {})
            .filter((t) => t.treeId === treeId && !hasPlaceholderTree(t))
            .map((t) => t.id);
          state.selectedTreeTokenIds = Array.from(new Set([...tokens.map((t) => t.id), ...loaded]));
          state.treeSelectionRequestId = null;
        }

        // Add tree token IDs to visibleTokenIds for connection line calculation
        const tokenIds = tokens.map((t) => t.id);
        state.visibleTokenIds = Array.from(new Set([...state.visibleTokenIds, ...tokenIds]));
      })
      .addCase(fetchTreeTokensForSelection.rejected, (state, action) => {
        if (action.meta.requestId === state.treeSelectionRequestId) {
          // Drop the previous tree's highlight: it would dim the newly selected token
          state.selectedTreeId = null;
          state.selectedTreeTokenIds = [];
          state.treeSelectionRequestId = null;
        }
        log.warn('[fetchTreeTokensForSelection] Failed:', action.error.message);
      })
      // Cross-slice: remove evicted tokens when cache cleanup completes
      // Uses addMatcher with string type to avoid circular import with nftMapCacheSlice
      .addMatcher(
        (
          action,
        ): action is { type: string; payload: { tokensToEvict: string[]; stats: unknown } } =>
          action.type === 'nftMapCache/performCacheCleanup/fulfilled',
        (state, action) => {
          const { tokensToEvict, stats } = action.payload;
          if (!stats) return; // Skipped cleanup

          tokensToEvict.forEach((tokenId) => {
            delete state.tokens[tokenId];
          });
        },
      );
  },
});

export const { updateViewport, insertMintedToken, setSelectedToken, clearTreeSelection } =
  nftMapSlice.actions;

/**
 * Issue #323 Phase 2: dispatch `insertMintedToken` with the optimistic token's `createdAt`
 * clamped up to the session cutoff, so a device whose clock lags the chain doesn't briefly
 * hide its own just-minted NFT under `selectSessionVisibleTokens`.
 *
 * Normalizing at the ACTION-PAYLOAD stage (a thunk) — not inside the reducer — is required:
 * `tokenPersistMiddleware` persists `action.payload` (not post-reducer state) to IndexedDB,
 * so a reducer-only clamp would save the pre-clamp token and it would reappear unfiltered on
 * reload. Here reducer, nftMapCacheSlice, middleware and IndexedDB all receive the same token.
 */
export const insertMintedTokenForSession =
  (token: Token): ThunkAction<void, { nftMap: NFTMapState }, unknown, Action> =>
  (dispatch, getState) => {
    let normalized = token;
    if (isCutoffEnabled()) {
      const cutoff = getState().nftMap.sessionCutoffEpochSec;
      if (cutoff > 0) {
        const clamped = Math.max(Number(token.createdAt), cutoff);
        normalized = { ...token, createdAt: String(clamped) };
      }
    }
    dispatch(insertMintedToken(normalized));
  };

export const selectNFTMapTokens = (state: { nftMap: NFTMapState }) => state.nftMap.tokens;
export const selectVisibleTokens = createSelector(
  [
    (state: { nftMap: NFTMapState }) => state.nftMap.tokens,
    (state: { nftMap: NFTMapState }) => state.nftMap.visibleTokenIds,
  ],
  (tokens, visibleTokenIds) => visibleTokenIds.map((id) => tokens[id]).filter(Boolean),
);
// Issue #323 Phase 2: session cutoff selectors + the Map/AR display gate.
export const selectSessionCutoffEpochSec = (state: { nftMap: NFTMapState }) =>
  state.nftMap.sessionCutoffEpochSec;
export const selectSessionCutoffStatus = (state: { nftMap: NFTMapState }) =>
  state.nftMap.sessionCutoffStatus;

// Stable empty reference so downstream memoization isn't invalidated each render.
const EMPTY_TOKENS: Token[] = [];

/**
 * Map + AR display selector. The GraphQL `createdAt_gte` filter alone is insufficient because
 * Redux/IndexedDB/tree-merge/optimistic-insert all re-introduce tokens that never passed the
 * server filter; this is the single client-side gate over all of them.
 * - disabled (prod / non-Amoy) → passthrough (behavior unchanged).
 * - status !== 'ready' (idle/loading/error) → [] : fail-closed + no old-session flash.
 * - cutoff <= 0 (unset) → all. cutoff > 0 → only createdAt >= cutoff.
 */
export const selectSessionVisibleTokens = createSelector(
  [selectVisibleTokens, selectSessionCutoffEpochSec, selectSessionCutoffStatus],
  (visibleTokens, cutoff, status): Token[] => {
    if (!isCutoffEnabled()) return visibleTokens;
    if (status !== 'ready') return EMPTY_TOKENS;
    if (cutoff <= 0) return visibleTokens;
    return visibleTokens.filter((token) => Number(token.createdAt) >= cutoff);
  },
);

export const selectMapViewport = (state: { nftMap: NFTMapState }) => state.nftMap.viewport;
export const selectMapLoading = (state: { nftMap: NFTMapState }) => state.nftMap.loading;
export const selectMapError = (state: { nftMap: NFTMapState }) => state.nftMap.error;

// Selected token selector for NFT detail panel
export const selectSelectedTokenId = (state: { nftMap: NFTMapState }) =>
  state.nftMap.selectedTokenId;

/**
 * Selector for processed selected token (with numeric fields)
 * Used by NFTDetailPanel for display
 *
 * Memoized: only recomputes when selectedTokenId or tokens change
 *
 * Note: selectedTokenId is the GraphQL entity ID (token.id), set by handleTokenClick
 * in MapComponent when a marker is clicked.
 */
export const selectProcessedSelectedToken = createSelector(
  [selectNFTMapTokens, selectSelectedTokenId],
  (tokens, selectedTokenId): ProcessedToken | null => {
    if (!selectedTokenId) return null;
    // selectedTokenId is token.id (GraphQL entity ID), search by id field
    const token = Object.values(tokens).find((t) => t.id === selectedTokenId);
    if (!token) return null;
    const processed = processTokenData([token]);
    return processed[0] ?? null;
  },
);

// Tree highlight selectors
export const selectSelectedTreeId = (state: { nftMap: NFTMapState }) => state.nftMap.selectedTreeId;
export const selectSelectedTreeTokenIds = (state: { nftMap: NFTMapState }) =>
  state.nftMap.selectedTreeTokenIds;

export default nftMapSlice.reducer;
