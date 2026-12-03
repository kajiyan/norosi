import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { Token } from '@/types/index';
import { cleanupTokenCache, isMemoryCritical, isMemoryWarning } from '@/utils/cacheManager';
import { cleanupTokenCacheByH3Cells } from '@/utils/h3CacheManager';
import { CACHE_CONFIG } from '@/config/cacheConstants';
import { createLogger } from '@/utils/logger';
import {
  fetchTokensForViewport,
  loadTokensFromIndexedDB,
  fetchTreeTokensForSelection,
  insertMintedToken,
  insertTemporaryToken,
  clearTokens,
} from './nftMapSlice';
import type { NFTMapState } from './nftMapSlice';

const log = createLogger('nftMapCache');

export interface NFTMapCacheState {
  cachedTokenIds: string[];
  tokenAccessTimestamps: Record<string, number>;
  tokenH3Cells: Record<
    string,
    {
      r6: string;
      r8: string;
      r10: string;
      r12: string;
    }
  >;
  cacheStats: {
    totalCached: number;
    totalEvicted: number;
    lastCleanupTime: number;
    cleanupCount: number;
    memoryEstimateMB: number;
  };
}

const initialState: NFTMapCacheState = {
  cachedTokenIds: [],
  tokenAccessTimestamps: {},
  tokenH3Cells: {},
  cacheStats: {
    totalCached: 0,
    totalEvicted: 0,
    lastCleanupTime: 0,
    cleanupCount: 0,
    memoryEstimateMB: 0,
  },
};

/**
 * Async thunk for cache cleanup.
 * Reads cross-slice state (nftMap.tokens, nftMapCache metadata) to compute eviction list.
 * Both nftMapSlice and nftMapCacheSlice respond to the fulfilled action via extraReducers.
 */
export const performCacheCleanup = createAsyncThunk(
  'nftMapCache/performCacheCleanup',
  async (_, { getState }) => {
    const state = getState() as { nftMap: NFTMapState; nftMapCache: NFTMapCacheState };
    const { nftMap } = state;
    const { nftMapCache } = state;

    // Skip if fetch in progress
    if (nftMap.loading) {
      log.debug('[performCacheCleanup] Skipped: fetch in progress');
      return { tokensToEvict: [] as string[], tokensToKeep: [] as string[], stats: null };
    }

    // Skip if too soon after last cleanup
    const now = Date.now();
    const timeSinceLastCleanup = now - (nftMapCache.cacheStats?.lastCleanupTime || 0);
    if (timeSinceLastCleanup < CACHE_CONFIG.CLEANUP_DEBOUNCE_MS) {
      log.debug('[performCacheCleanup] Skipped: too soon after last cleanup');
      return { tokensToEvict: [] as string[], tokensToKeep: [] as string[], stats: null };
    }

    // Choose cleanup strategy based on configuration
    let tokensToKeep: string[];
    let tokensToEvict: string[];
    let stats: {
      initialCount: number;
      keptCount: number;
      evictedCount: number;
      memoryFreedMB: number;
    };

    if (CACHE_CONFIG.USE_H3_CELL_FILTERING) {
      const h3Result = cleanupTokenCacheByH3Cells(
        nftMap.tokens,
        nftMapCache.tokenH3Cells || {},
        nftMap.h3Cells,
        nftMapCache.tokenAccessTimestamps || {},
      );
      tokensToKeep = h3Result.tokensToKeep;
      tokensToEvict = h3Result.tokensToEvict;

      stats = {
        initialCount: Object.keys(nftMap.tokens).length,
        keptCount: tokensToKeep.length,
        evictedCount: tokensToEvict.length,
        memoryFreedMB: parseFloat(((tokensToEvict.length * 1.8) / 1024).toFixed(2)),
      };
    } else {
      const result = cleanupTokenCache(
        nftMap.tokens,
        nftMapCache.tokenAccessTimestamps || {},
        nftMap.viewport,
        nftMap.h3Cells,
      );
      tokensToKeep = result.tokensToKeep;
      tokensToEvict = result.tokensToEvict;
      stats = result.stats;
    }

    log.debug('[performCacheCleanup] Completed:', {
      ...stats,
      method: CACHE_CONFIG.USE_H3_CELL_FILTERING ? 'H3-based' : 'Geographic bounds',
    });

    if (isMemoryCritical(stats.keptCount)) {
      log.error('[performCacheCleanup] CRITICAL: Memory usage is critical!');
    } else if (isMemoryWarning(stats.keptCount)) {
      log.warn('[performCacheCleanup] WARNING: Memory usage is approaching limit');
    }

    return { tokensToEvict, tokensToKeep, stats };
  },
);

const nftMapCacheSlice = createSlice({
  name: 'nftMapCache',
  initialState,
  reducers: {
    updateTokenAccess: (state, action: PayloadAction<string[]>) => {
      const now = Date.now();
      action.payload.forEach((tokenId) => {
        state.tokenAccessTimestamps[tokenId] = now;
      });
    },
  },
  extraReducers: (builder) => {
    builder
      // --- fetchTokensForViewport.fulfilled: track cache metadata ---
      .addCase(fetchTokensForViewport.fulfilled, (state, action) => {
        const { tokens } = action.payload;
        const now = Date.now();

        tokens.forEach((token: Token) => {
          state.tokenAccessTimestamps[token.id] = now;
          state.tokenH3Cells[token.id] = {
            r6: token.h3r6,
            r8: token.h3r8,
            r10: token.h3r10,
            r12: token.h3r12,
          };
        });
      })
      // --- loadTokensFromIndexedDB.fulfilled: track cache metadata ---
      .addCase(loadTokensFromIndexedDB.fulfilled, (state, action) => {
        const { tokens } = action.payload;
        const now = Date.now();

        tokens.forEach((token: Token) => {
          if (!state.tokenAccessTimestamps[token.id]) {
            state.tokenAccessTimestamps[token.id] = now;
            state.tokenH3Cells[token.id] = {
              r6: token.h3r6,
              r8: token.h3r8,
              r10: token.h3r10,
              r12: token.h3r12,
            };
          }
        });
      })
      // --- fetchTreeTokensForSelection.fulfilled: track cache metadata ---
      .addCase(fetchTreeTokensForSelection.fulfilled, (state, action) => {
        const { tokens } = action.payload;
        const now = Date.now();

        tokens.forEach((token: Token) => {
          if (!state.tokenAccessTimestamps[token.id]) {
            state.tokenAccessTimestamps[token.id] = now;
            state.tokenH3Cells[token.id] = {
              r6: token.h3r6,
              r8: token.h3r8,
              r10: token.h3r10,
              r12: token.h3r12,
            };
          }
        });
      })
      // --- insertMintedToken: track cache metadata for newly minted token ---
      .addCase(insertMintedToken, (state, action) => {
        const token = action.payload;
        const now = Date.now();
        state.tokenAccessTimestamps[token.id] = now;
        state.tokenH3Cells[token.id] = {
          r6: token.h3r6,
          r8: token.h3r8,
          r10: token.h3r10,
          r12: token.h3r12,
        };
        if (!state.cachedTokenIds.includes(token.id)) {
          state.cachedTokenIds.push(token.id);
        }
      })
      // --- insertTemporaryToken: track cache metadata for temporary token ---
      .addCase(insertTemporaryToken, (state, action) => {
        const token = action.payload;
        const now = Date.now();
        state.tokenAccessTimestamps[token.id] = now;
        state.tokenH3Cells[token.id] = {
          r6: token.h3r6,
          r8: token.h3r8,
          r10: token.h3r10,
          r12: token.h3r12,
        };
      })
      // --- clearTokens: reset cache metadata ---
      .addCase(clearTokens, (state) => {
        state.cachedTokenIds = [];
        state.tokenAccessTimestamps = {};
        state.tokenH3Cells = {};
      })
      // --- performCacheCleanup.fulfilled: update cache metadata ---
      .addCase(performCacheCleanup.fulfilled, (state, action) => {
        const { tokensToEvict, tokensToKeep, stats } = action.payload;
        if (!stats) return; // Skipped cleanup

        const now = Date.now();

        tokensToEvict.forEach((tokenId) => {
          delete state.tokenAccessTimestamps[tokenId];
          delete state.tokenH3Cells[tokenId];
        });

        state.cachedTokenIds = tokensToKeep;

        state.cacheStats = {
          totalCached: stats.keptCount,
          totalEvicted: (state.cacheStats?.totalEvicted || 0) + stats.evictedCount,
          lastCleanupTime: now,
          cleanupCount: (state.cacheStats?.cleanupCount || 0) + 1,
          memoryEstimateMB: parseFloat(((stats.keptCount * 1.8) / 1024).toFixed(2)),
        };
      });
  },
});

export const { updateTokenAccess } = nftMapCacheSlice.actions;

// Selectors
export const selectCacheStats = (state: { nftMapCache: NFTMapCacheState }) =>
  state.nftMapCache.cacheStats;

export default nftMapCacheSlice.reducer;
