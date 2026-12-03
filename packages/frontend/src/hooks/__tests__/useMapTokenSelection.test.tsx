import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createTestStore } from '@/test-utils/createTestStore';
import {
  fetchTreeTokensForSelection,
  insertMintedToken,
  setSelectedToken,
} from '@/lib/slices/nftMapSlice';
import type { Token } from '@/types';
import type { ProcessedToken } from '@/types/mapTypes';
import { useMapTokenSelection } from '../useMapTokenSelection';

jest.mock('@/lib/slices/nftMapSlice', () => ({
  __esModule: true,
  ...jest.requireActual('@/lib/slices/nftMapSlice'),
  // Plain action instead of the network thunk; the lifecycle types keep the
  // slices that addCase() on it (nftMapCacheSlice) constructible.
  fetchTreeTokensForSelection: Object.assign(
    jest.fn((arg: unknown) => ({ type: 'test/fetchTree', payload: arg })),
    { pending: { type: 'test/p' }, fulfilled: { type: 'test/f' }, rejected: { type: 'test/r' } },
  ),
}));
const mockFetchTree = fetchTreeTokensForSelection as unknown as jest.Mock;

// Two NFTs a few metres apart, in different trees.
const tokenA = { id: 'a', tokenId: '35681200139767100', treeId: '7' };
const tokenB = { id: 'b', tokenId: '35681230139767130', treeId: '9' };

function render(linkedTokenId: string | null, loaded = [tokenA, tokenB]) {
  const store = createTestStore();
  // The store's loaded tokens (by entity id), where the URL's tokenId is looked up.
  for (const t of loaded) store.dispatch(insertMintedToken(t as unknown as Token));
  const hook = renderHook(
    ({ processedTokens }: { processedTokens: ProcessedToken[] }) =>
      useMapTokenSelection({ processedTokens, linkedTokenId }),
    {
      initialProps: { processedTokens: loaded as unknown as ProcessedToken[] },
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    },
  );
  return { ...hook, store };
}

describe('useMapTokenSelection — the token the URL selects (?select=<tokenId>)', () => {
  beforeEach(() => mockFetchTree.mockClear());

  it('selects exactly that token, as a tap would (detail panel + its tree), not a neighbour', () => {
    const { store, result } = render(tokenA.tokenId);
    expect(store.getState().nftMap.selectedTokenId).toBe('a');
    expect(mockFetchTree).toHaveBeenCalledTimes(1);
    expect(mockFetchTree).toHaveBeenCalledWith({ treeId: '7' });
    expect(result.current.selectedNftTokenId).toBe(tokenA.tokenId);
    expect(result.current.linkPending).toBe(false);
  });

  it('selects nothing while that token is not loaded, even with a neighbour right there', () => {
    const { store, result } = render(tokenA.tokenId, [tokenB]);
    expect(store.getState().nftMap.selectedTokenId).toBeNull();
    expect(mockFetchTree).not.toHaveBeenCalled();
    expect(result.current.linkPending).toBe(true);
  });

  // A dismissal ends the pending link too: a token indexed minutes later must not pop open.
  it.each(['handleMapBackgroundClick', 'handleDetailPanelClose'] as const)(
    'a dismissal (%s) drops the pending link for good',
    (dismiss) => {
      const { store, result, rerender } = render(tokenA.tokenId, [tokenB]);
      act(() => result.current[dismiss]());
      expect(result.current.linkPending).toBe(false);
      store.dispatch(insertMintedToken(tokenA as unknown as Token));
      rerender({ processedTokens: [tokenB, tokenA] as unknown as ProcessedToken[] });
      expect(store.getState().nftMap.selectedTokenId).toBeNull();
      expect(mockFetchTree).not.toHaveBeenCalled();
    },
  );

  it("drops the pending URL selection once the user taps another NFT (the user's choice stands)", () => {
    const { store, result, rerender } = render(tokenA.tokenId, [tokenB]);
    act(() => result.current.handleTokenClick('b', '9'));
    expect(store.getState().nftMap.selectedTokenId).toBe('b');
    // A arrives later (indexed, scrolled in): B stays selected, no second tree fetch.
    store.dispatch(insertMintedToken(tokenA as unknown as Token));
    rerender({ processedTokens: [tokenB, tokenA] as unknown as ProcessedToken[] });
    expect(store.getState().nftMap.selectedTokenId).toBe('b');
    expect(mockFetchTree).toHaveBeenCalledTimes(1);
    expect(mockFetchTree).toHaveBeenCalledWith({ treeId: '9' });
  });

  it('keeps one handleTokenClick across data refreshes, and it acts on the latest tokens', () => {
    const { store, result, rerender } = render(null, [tokenB]);
    const first = result.current.handleTokenClick;
    rerender({ processedTokens: [tokenB, tokenA] as unknown as ProcessedToken[] });
    expect(result.current.handleTokenClick).toBe(first);
    act(() => result.current.handleTokenClick('a', '7'));
    expect(store.getState().nftMap.selectedTokenId).toBe('a');
    expect(mockFetchTree).toHaveBeenCalledWith({ treeId: '7' });
  });

  it('selects nothing without a token in the URL', () => {
    render(null);
    expect(mockFetchTree).not.toHaveBeenCalled();
  });
});

describe('useMapTokenSelection — the selected NFT for the URL', () => {
  it('is the tapped NFT, and null once deselected', () => {
    const { store, result } = render(null);
    act(() => result.current.handleTokenClick('b', '9'));
    expect(result.current.selectedNftTokenId).toBe(tokenB.tokenId);
    act(() => result.current.handleDetailPanelClose());
    expect(result.current.selectedNftTokenId).toBeNull();
    expect(store.getState().nftMap.selectedTokenId).toBeNull();
  });

  // Temporary signals are not put into the URL.
  it('is null for a temporary signal', () => {
    const { store, result } = render(null);
    act(() => {
      store.dispatch(setSelectedToken('sig_abc'));
    });
    expect(result.current.selectedNftTokenId).toBeNull();
  });
});
