/**
 * Tapping a marker highlights "this relay's lineage": an NFT's own tree; for a temporary
 * signal (no treeId of its own), the tree of the NFT its chain is rooted at — resolved from
 * the rootId when that NFT isn't loaded; nothing when the chain is rooted at a signal. The
 * signals hanging off the selected tree stay bright. (#401)
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import type { ProcessedToken } from '@/types/mapTypes';
import type { Signal, Token } from '@/types/index';

const mockFetchTree = jest.fn((p: unknown) => ({ type: 'MOCK_FETCH_TREE', payload: p }));

jest.mock('@/lib/slices/nftMapSlice', () => {
  const actual = jest.requireActual('@/lib/slices/nftMapSlice');
  Object.assign(mockFetchTree, actual.fetchTreeTokensForSelection);
  return { __esModule: true, ...actual, fetchTreeTokensForSelection: mockFetchTree };
});
jest.mock('@/lib/analytics', () => ({ tracker: { track: jest.fn() } }));

/* eslint-disable @typescript-eslint/no-require-imports -- imports must follow hoisted Jest mocks */
const { createTestStore } =
  require('@/test-utils/createTestStore') as typeof import('@/test-utils/createTestStore');
const { fetchTreeTokensForSelection } =
  require('@/lib/slices/nftMapSlice') as typeof import('@/lib/slices/nftMapSlice');
const { signalToProcessedToken } =
  require('@/utils/mapDataTransform') as typeof import('@/utils/mapDataTransform');
const { useMapTokenSelection } =
  require('@/hooks/useMapTokenSelection') as typeof import('@/hooks/useMapTokenSelection');
/* eslint-enable @typescript-eslint/no-require-imports */

type Store = ReturnType<typeof createTestStore>;
const wrapper = (store: Store) =>
  function StoreWrapper({ children }: { children: React.ReactNode }) {
    return <Provider store={store}>{children}</Provider>;
  };

const nft = (id: string, treeId: string) =>
  ({
    id,
    tokenId: id,
    treeId,
    numericLatitude: 35.68,
    numericLongitude: 139.7,
    referringTo: [],
    referredBy: [],
  }) as unknown as ProcessedToken;

// Through the real conversion, so the rootId / rootType pass-through is part of the test
const signal = (signalId: string, parentId: string | undefined, rootId: string) =>
  signalToProcessedToken({
    signalId,
    latitude: 35_680_000,
    longitude: 139_700_000,
    quadrant: 0,
    h3r6: 'a',
    h3r8: 'b',
    h3r10: 'c',
    h3r12: 'd',
    message: '',
    colorIndex: 13,
    parentId,
    parentType: parentId ? (parentId.startsWith('sig_') ? 'signal' : 'nft') : undefined,
    rootId,
    rootType: rootId.startsWith('sig_') ? 'signal' : 'nft',
    createdAt: 1,
    expiresAt: 2,
  } satisfies Signal);

// Tree 5 = NFTs 1, 2 with sig_a → 2 and sig_b → sig_a under it; sig_r is self-rooted;
// sig_far hangs off NFT 42, which isn't loaded; NFT 9 is tree 7
const tokens = [
  nft('1', '5'),
  nft('2', '5'),
  signal('sig_a', '2', '2'),
  signal('sig_b', 'sig_a', '2'),
  signal('sig_r', undefined, 'sig_r'),
  signal('sig_far', '42', '42'),
  nft('9', '7'),
];

const selectTree5 = (store: Store) => {
  store.dispatch(fetchTreeTokensForSelection.pending('r', { treeId: '5' }));
  store.dispatch(
    fetchTreeTokensForSelection.fulfilled(
      { tokens: [nft('1', '5'), nft('2', '5')] as unknown as Token[], treeId: '5' },
      'r',
      { treeId: '5' },
    ),
  );
};

const render = (store: Store) =>
  renderHook(() => useMapTokenSelection({ processedTokens: tokens }), {
    wrapper: wrapper(store),
  });

beforeEach(() => mockFetchTree.mockClear());

describe('useMapTokenSelection — tree highlight as the relay lineage', () => {
  it('tapping an NFT selects it and fetches its own tree', () => {
    const store = createTestStore();
    const { result } = render(store);
    act(() => result.current.handleTokenClick('1', '5'));
    expect(mockFetchTree).toHaveBeenCalledWith({ treeId: '5' });
    expect(store.getState().nftMap.selectedTokenId).toBe('1');
  });

  it('tapping a signal fetches the tree of the NFT its chain is rooted at', () => {
    const store = createTestStore();
    const { result } = render(store);
    act(() => result.current.handleTokenClick('sig_b', ''));
    expect(mockFetchTree).toHaveBeenCalledTimes(1);
    expect(mockFetchTree).toHaveBeenCalledWith({ treeId: '5' });
    expect(store.getState().nftMap.selectedTokenId).toBe('sig_b');
  });

  it('tapping a signal whose root NFT is not loaded resolves the tree from the rootId', () => {
    const store = createTestStore();
    const { result } = render(store);
    act(() => result.current.handleTokenClick('sig_far', ''));
    expect(mockFetchTree).toHaveBeenCalledWith({ rootId: '42' });
    expect(store.getState().nftMap.selectedTokenId).toBe('sig_far');
  });

  it('tapping a signal-rooted signal clears the highlight and keeps the signal selected', () => {
    const store = createTestStore();
    selectTree5(store);
    const { result } = render(store);
    act(() => result.current.handleTokenClick('sig_r', ''));
    expect(mockFetchTree).not.toHaveBeenCalled();
    expect(store.getState().nftMap.selectedTreeId).toBeNull();
    expect(store.getState().nftMap.selectedTokenId).toBe('sig_r');
  });

  it('dims everything outside the selected tree except the signals hanging off it', () => {
    const store = createTestStore();
    selectTree5(store);
    const { result } = render(store);
    const dimmed = result.current.dimmedTokenIds!;
    expect([...dimmed].sort()).toEqual(['9', 'sig_far', 'sig_r']);
  });
});
