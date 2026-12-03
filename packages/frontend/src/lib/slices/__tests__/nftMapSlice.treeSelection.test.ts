/**
 * Tree highlight vs. fetches still in flight: a tap or clear that comes after a tree fetch
 * started has already decided what is selected, so that fetch may not set the highlight
 * when it lands (a tapped signal with no NFT root would otherwise get an unrelated tree
 * back a moment later).
 */
import type { Token } from '@/types/index';
import { createTestStore } from '@/test-utils/createTestStore';
import reducer, {
  clearTreeSelection,
  fetchTreeTokensForSelection,
  insertMintedToken,
} from '../nftMapSlice';

const mockQuery = jest.fn();
jest.mock('@/lib/graphql/client', () => ({
  apolloClient: { query: (opts: unknown) => mockQuery(opts) },
}));

const treeOf = (treeId: string, ids: string[]) => ({
  treeId,
  tokens: ids.map((id) => ({ id, treeId })) as Token[],
});

describe('nftMapSlice — tree selection and in-flight fetches', () => {
  it('ignores a tree fetch that completes after the highlight was cleared', () => {
    let s = reducer(undefined, fetchTreeTokensForSelection.pending('a', { treeId: '5' }));
    s = reducer(s, clearTreeSelection());
    s = reducer(
      s,
      fetchTreeTokensForSelection.fulfilled(treeOf('5', ['1', '2']), 'a', { treeId: '5' }),
    );
    expect(s.selectedTreeId).toBeNull();
    expect(s.selectedTreeTokenIds).toEqual([]);
    // its tokens are still merged (valid data, just not the selection)
    expect(Object.keys(s.tokens)).toEqual(['1', '2']);
  });

  it('lets the latest of two overlapping tree fetches win, whichever lands last', () => {
    let s = reducer(undefined, fetchTreeTokensForSelection.pending('a', { treeId: '5' }));
    s = reducer(s, fetchTreeTokensForSelection.pending('b', { treeId: '7' }));
    s = reducer(s, fetchTreeTokensForSelection.fulfilled(treeOf('7', ['9']), 'b', { treeId: '7' }));
    s = reducer(
      s,
      fetchTreeTokensForSelection.fulfilled(treeOf('5', ['1', '2']), 'a', { treeId: '5' }),
    );
    expect(s.selectedTreeId).toBe('7');
    expect(s.selectedTreeTokenIds).toEqual(['9']);
  });

  it('keeps the latest fetch in flight when an older one fails', () => {
    let s = reducer(undefined, fetchTreeTokensForSelection.pending('a', { treeId: '5' }));
    s = reducer(s, fetchTreeTokensForSelection.pending('b', { treeId: '7' }));
    s = reducer(s, fetchTreeTokensForSelection.rejected(new Error('x'), 'a', { treeId: '5' }));
    expect(s.treeSelectionRequestId).toBe('b');
    s = reducer(s, fetchTreeTokensForSelection.rejected(new Error('x'), 'b', { treeId: '7' }));
    expect(s.treeSelectionRequestId).toBeNull();
  });

  it("drops the previous tree's highlight when the latest fetch fails", () => {
    let s = reducer(undefined, fetchTreeTokensForSelection.pending('a', { treeId: '5' }));
    s = reducer(s, fetchTreeTokensForSelection.fulfilled(treeOf('5', ['1']), 'a', { treeId: '5' }));
    s = reducer(s, fetchTreeTokensForSelection.pending('b', { treeId: '7' }));
    s = reducer(s, fetchTreeTokensForSelection.rejected(new Error('429'), 'b', { treeId: '7' }));
    expect(s.selectedTreeId).toBeNull();
    expect(s.selectedTreeTokenIds).toEqual([]);
  });

  it('counts loaded NFTs of the tree that a cached fetch result predates', () => {
    let s = reducer(undefined, insertMintedToken({ id: '3', treeId: '5' } as Token));
    s = reducer(s, insertMintedToken({ id: '8', treeId: '7' } as Token));
    s = reducer(s, fetchTreeTokensForSelection.pending('a', { treeId: '5' }));
    s = reducer(s, fetchTreeTokensForSelection.fulfilled(treeOf('5', ['1']), 'a', { treeId: '5' }));
    expect([...s.selectedTreeTokenIds].sort()).toEqual(['1', '3']);
  });

  it('keeps a fetched NFT whose stored copy still has the just-minted placeholder tree', () => {
    const placeholder = { id: '1', treeId: '0', blockNumber: '0' } as Token;
    let s = reducer(undefined, insertMintedToken(placeholder));
    s = reducer(s, fetchTreeTokensForSelection.pending('a', { treeId: '12' }));
    s = reducer(
      s,
      fetchTreeTokensForSelection.fulfilled(treeOf('12', ['1', '2']), 'a', { treeId: '12' }),
    );
    expect([...s.selectedTreeTokenIds].sort()).toEqual(['1', '2']);
  });

  it("never counts a just-minted NFT's placeholder '0' as tree 0", () => {
    const placeholder = { id: '3', treeId: '0', blockNumber: '0' } as Token;
    let s = reducer(undefined, insertMintedToken(placeholder));
    s = reducer(s, fetchTreeTokensForSelection.pending('a', { treeId: '0' }));
    s = reducer(s, fetchTreeTokensForSelection.fulfilled(treeOf('0', ['1']), 'a', { treeId: '0' }));
    expect(s.selectedTreeTokenIds).toEqual(['1']);
  });
});

describe('fetchTreeTokensForSelection — by root NFT', () => {
  beforeEach(() => mockQuery.mockReset());

  it("resolves the root NFT's tree on the subgraph, then selects that tree", async () => {
    mockQuery
      .mockResolvedValueOnce({ data: { token: { id: '42', treeId: '5' } } })
      .mockResolvedValueOnce({ data: { treeTokens: [{ id: '42', treeId: '5' }] } });
    const store = createTestStore();
    await store.dispatch(fetchTreeTokensForSelection({ rootId: '42' }));
    expect(mockQuery.mock.calls[0][0].variables).toEqual({ id: '42' });
    // a null answer for a not-yet-indexed NFT must not be served from the cache later
    expect(mockQuery.mock.calls[0][0].fetchPolicy).toBe('network-only');
    expect(mockQuery.mock.calls[1][0].variables).toEqual({ treeId: 5 });
    expect(store.getState().nftMap.selectedTreeId).toBe('5');
    expect(store.getState().nftMap.selectedTreeTokenIds).toEqual(['42']);
  });

  it('selects nothing when the root NFT is not on the subgraph', async () => {
    mockQuery.mockResolvedValueOnce({ data: { token: null } });
    const store = createTestStore();
    await store.dispatch(fetchTreeTokensForSelection({ rootId: '42' }));
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(store.getState().nftMap.selectedTreeId).toBeNull();
  });
});
