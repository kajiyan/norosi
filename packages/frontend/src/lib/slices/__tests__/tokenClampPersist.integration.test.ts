/**
 * Issue #323 Phase 2 — end-to-end: `insertMintedTokenForSession` clamps `createdAt` and the
 * CLAMPED token is what reaches IndexedDB. `tokenPersistMiddleware` persists `action.payload`
 * (not post-reducer state), so this exercises the real store → middleware → `saveTokens()`
 * path that a reducer-only clamp would have broken.
 */
import { configureStore } from '@reduxjs/toolkit';
import type { Token } from '@/types/index';

const mockSaveTokens = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/db/tokenCacheDB', () => ({
  tokenCacheDB: {
    saveTokens: mockSaveTokens,
    getTokensByH3Cells: jest.fn().mockResolvedValue([]),
    cleanup: jest.fn().mockResolvedValue(0),
  },
}));

// require() AFTER the mock: an `import` of nftMapSlice would be hoisted above the
// `const mockSaveTokens`, running the tokenCacheDB mock factory before the const initializes.
const {
  default: nftMapReducer,
  insertMintedTokenForSession,
  fetchSessionCutoff,
} = require('@/lib/slices/nftMapSlice') as typeof import('@/lib/slices/nftMapSlice');
const { tokenPersistMiddleware } =
  require('@/lib/middleware/tokenPersistMiddleware') as typeof import('@/lib/middleware/tokenPersistMiddleware');

function makeStore() {
  return configureStore({
    reducer: { nftMap: nftMapReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(tokenPersistMiddleware),
  });
}

const token = (createdAt: string): Token =>
  ({ id: 'x', createdAt, latitude: '0', longitude: '0' }) as Token;

function setCutoff(store: ReturnType<typeof makeStore>, cutoffEpochSec: number) {
  store.dispatch(
    fetchSessionCutoff.fulfilled(
      { cutoffEpochSec, revision: 1, updatedAt: cutoffEpochSec },
      'r',
      undefined,
    ),
  );
}

describe('insertMintedTokenForSession → IndexedDB persistence (Issue #323 Phase 2)', () => {
  const OLD = process.env.NEXT_PUBLIC_CHAIN_ID;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002'; // stg (cutoff enabled)
  });
  afterAll(() => {
    if (OLD === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = OLD;
  });

  it('stg: the CLAMPED token (createdAt = cutoff) is what tokenPersistMiddleware saves', () => {
    const store = makeStore();
    setCutoff(store, 500);
    store.dispatch(insertMintedTokenForSession(token('100')));
    expect(mockSaveTokens).toHaveBeenCalledTimes(1);
    expect(mockSaveTokens.mock.calls[0][0][0].createdAt).toBe('500');
    // and the same clamped value is in the store
    expect(store.getState().nftMap.tokens['x'].createdAt).toBe('500');
  });

  it('stg: createdAt already >= cutoff is persisted unchanged', () => {
    const store = makeStore();
    setCutoff(store, 500);
    store.dispatch(insertMintedTokenForSession(token('900')));
    expect(mockSaveTokens.mock.calls[0][0][0].createdAt).toBe('900');
  });

  it('disabled (prod / non-Amoy): persists the un-clamped token', () => {
    process.env.NEXT_PUBLIC_CHAIN_ID = '137';
    const store = makeStore();
    setCutoff(store, 500);
    store.dispatch(insertMintedTokenForSession(token('100')));
    expect(mockSaveTokens.mock.calls[0][0][0].createdAt).toBe('100');
  });
});
