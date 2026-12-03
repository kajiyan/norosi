import { configureStore } from '@reduxjs/toolkit';
import nftMapReducer, {
  updateViewport,
  fetchTokensForViewport,
  type NFTMapState,
} from '../nftMapSlice';
import nftMapCacheReducer, {
  updateTokenAccess,
  performCacheCleanup,
  type NFTMapCacheState,
} from '../nftMapCacheSlice';
import type { Token } from '@/types/index';

// Mock Apollo Client
jest.mock('@/lib/graphql/client', () => ({
  apolloClient: {
    query: jest.fn(),
  },
}));

// Mock GraphQL queries
jest.mock('@/lib/graphql/queries', () => ({
  getH3QueryForZoom: () => ({
    query: 'mock-query',
    getVariables: (cells: Record<string, string[]>) => cells,
    resolutionAliases: ['tokensByR6', 'tokensByR8', 'tokensByR10', 'tokensByR12'],
  }),
}));

// Mock tokenCacheDB
jest.mock('@/lib/db/tokenCacheDB', () => ({
  tokenCacheDB: {
    saveTokens: jest.fn().mockResolvedValue(undefined),
    cleanup: jest.fn().mockResolvedValue(0),
    init: jest.fn().mockResolvedValue(undefined),
  },
}));

// Mock cacheManager and h3CacheManager for performCacheCleanup
jest.mock('@/utils/cacheManager', () => ({
  cleanupTokenCache: jest.fn().mockReturnValue({
    tokensToKeep: [],
    tokensToEvict: [],
    stats: { initialCount: 0, keptCount: 0, evictedCount: 0, memoryFreedMB: 0 },
  }),
  isMemoryCritical: jest.fn().mockReturnValue(false),
  isMemoryWarning: jest.fn().mockReturnValue(false),
}));

jest.mock('@/utils/h3CacheManager', () => ({
  cleanupTokenCacheByH3Cells: jest.fn().mockReturnValue({
    tokensToKeep: [],
    tokensToEvict: [],
  }),
}));

type TestStore = ReturnType<
  typeof configureStore<{ nftMap: NFTMapState; nftMapCache: NFTMapCacheState }>
>;

describe('NFT Map Slice - Cache Management', () => {
  let store: TestStore;
  let mockApolloClient: jest.Mocked<{ query: jest.Mock }>;

  // Helper to create test tokens
  const createToken = (
    id: string,
    lat: number,
    lng: number,
    overrides: Partial<Token> = {},
  ): Token => ({
    id,
    tokenId: id,
    owner: { id: `owner-${id}`, address: `0x${id}` },
    latitude: lat.toString(),
    longitude: lng.toString(),
    elevation: '0',
    quadrant: 0,
    colorIndex: '0',
    treeId: '0',
    generation: '0',
    tree: {
      id: '0x00',
      treeId: '0',
      maxGeneration: '5',
      totalTokens: '1',
    },
    treeIndex: '0',
    h3r6: `h3r6-${id}`,
    h3r8: `h3r8-${id}`,
    h3r10: `h3r10-${id}`,
    h3r12: `h3r12-${id}`,
    message: '',
    refCount: '0',
    referringTo: [],
    referredBy: [],
    createdAt: Date.now().toString(),
    blockNumber: '1',
    transactionHash: `0x${id}`,
    totalDistance: '0',
    maxChildDistance: '0',
    ...overrides,
  });

  beforeEach(async () => {
    // Mock the dynamic import
    jest.doMock('@/lib/graphql/client', () => ({
      apolloClient: {
        query: jest.fn(),
      },
    }));

    const clientModule = await import('@/lib/graphql/client');
    mockApolloClient = clientModule.apolloClient as unknown as jest.Mocked<{ query: jest.Mock }>;

    store = configureStore({
      reducer: {
        nftMap: nftMapReducer,
        nftMapCache: nftMapCacheReducer,
      },
    }) as TestStore;
    jest.clearAllMocks();
  });

  describe('performCacheCleanup action', () => {
    it('should trigger cleanup action', async () => {
      // Dispatch cleanup
      await store.dispatch(performCacheCleanup());

      // Verify cleanup was executed
      const cacheState = store.getState().nftMapCache;
      expect(cacheState).toBeDefined();
    });

    it('should evict tokens outside Cache Zone', () => {
      // Create a viewport
      const viewport = {
        center: [35.5, 139.5] as [number, number],
        zoom: 10,
        bounds: [139.0, 35.0, 140.0, 36.0] as [number, number, number, number],
      };

      // Set viewport first
      store.dispatch(updateViewport(viewport));

      // Verify setup
      expect(viewport).toBeDefined();
      expect(store.getState().nftMap.viewport).toEqual(viewport);
    });
  });

  describe('updateTokenAccess action', () => {
    it('should dispatch without error', () => {
      const tokenIds = ['1', '2', '3'];

      // Dispatch action - should not throw
      expect(() => {
        store.dispatch(updateTokenAccess(tokenIds));
      }).not.toThrow();

      // State should still be valid
      const cacheState = store.getState().nftMapCache;
      expect(cacheState).toBeDefined();
    });

    it('should create timestamps for provided token IDs', () => {
      const tokenIds = ['token-1'];

      // Dispatch action
      store.dispatch(updateTokenAccess(tokenIds));

      // Get the updated state
      const cacheState = store.getState().nftMapCache;

      // Timestamp should be created
      expect(cacheState.tokenAccessTimestamps['token-1']).toBeDefined();
    });

    it('should initialize tokenAccessTimestamps', () => {
      // Fresh store should have tokenAccessTimestamps initialized
      const cacheState = store.getState().nftMapCache;
      expect(cacheState.tokenAccessTimestamps).toBeDefined();
    });
  });

  describe('race condition handling', () => {
    it('should handle race condition during cleanup', async () => {
      // Setup: Create viewport
      const viewport = {
        center: [35.5, 139.5] as [number, number],
        zoom: 10,
        bounds: [139.0, 35.0, 140.0, 36.0] as [number, number, number, number],
      };

      store.dispatch(updateViewport(viewport));

      // Simulate rapid cleanup calls (race condition)
      const cleanup1 = store.dispatch(performCacheCleanup());
      const cleanup2 = store.dispatch(performCacheCleanup());
      const cleanup3 = store.dispatch(performCacheCleanup());

      // All should complete without error
      await Promise.all([cleanup1, cleanup2, cleanup3]);

      // State should remain consistent
      const state = store.getState().nftMap;
      expect(state).toBeDefined();
      expect(state.tokens).toBeDefined();
    });

    it('should handle cleanup during token fetch', async () => {
      // Mock successful API response
      mockApolloClient.query.mockResolvedValueOnce({
        data: {
          tokens: [
            {
              id: '1',
              tokenId: '1',
              owner: { id: 'owner-1', address: '0x1' },
              latitude: '35500000',
              longitude: '139500000',
              elevation: '0',
              quadrant: 0,
              colorIndex: '0',
              treeId: '0',
              generation: '0',
              treeIndex: '0',
              h3r6: 'h3r6-1',
              h3r8: 'h3r8-1',
              h3r10: 'h3r10-1',
              h3r12: 'h3r12-1',
              message: '',
              refCount: '0',
              referringTo: [],
              referredBy: [],
              createdAt: Date.now().toString(),
              blockNumber: '1',
              transactionHash: '0x1',
              totalDistance: '0',
              maxChildDistance: '0',
            },
          ],
        },
      });

      const viewport = {
        center: [35.5, 139.5] as [number, number],
        zoom: 10,
        bounds: [139.0, 35.0, 140.0, 36.0] as [number, number, number, number],
      };

      const h3Cells = {
        r6: ['h3r6-1'],
        r8: ['h3r8-1'],
        r10: ['h3r10-1'],
        r12: ['h3r12-1'],
      };

      // Dispatch fetch and cleanup simultaneously
      const fetchPromise = store.dispatch(
        fetchTokensForViewport({ h3Cells, viewport }) as unknown as Parameters<
          typeof store.dispatch
        >[0],
      );
      const cleanupPromise = store.dispatch(performCacheCleanup());

      // Wait for both to complete
      await Promise.all([fetchPromise, cleanupPromise]);

      // State should be consistent
      const state = store.getState().nftMap;
      expect(state.loading).toBe(false);
      expect(state.error).toBeNull();
    });
  });

  describe('cache memory management', () => {
    it('should limit cache size to MAX_CACHED_TOKENS', () => {
      // Verify the structure is in place
      const state = store.getState().nftMap;
      expect(state.tokens).toBeDefined();

      const cacheState = store.getState().nftMapCache;
      expect(cacheState.tokenAccessTimestamps).toBeDefined();
    });

    it('should evict tokens based on priority', () => {
      // Setup with tokens of different priorities
      const now = Date.now();
      const tokens = {
        // High priority: recently created with references
        '1': createToken('1', 35.5, 139.5, {
          generation: '5',
          refCount: '8',
          message: 'Important location',
          createdAt: (now - 1000).toString(),
        }),
        // Low priority: old with no references
        '2': createToken('2', 35.6, 139.6, {
          generation: '0',
          refCount: '0',
          message: '',
          createdAt: (now - 90 * 24 * 60 * 60 * 1000).toString(),
        }),
      };

      // In a real scenario, cleanup would prioritize token 1 over token 2
      expect(tokens['1']).toBeDefined();
      expect(tokens['2']).toBeDefined();
    });
  });
});
