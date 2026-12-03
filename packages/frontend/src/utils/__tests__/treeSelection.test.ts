/**
 * Tree membership for the map's tree highlight: an NFT by its id, a temporary signal by the
 * NFT its chain is rooted at (any depth). A signal has no treeId of its own ('').
 */
import type { ProcessedToken } from '@/types/mapTypes';
import { isInTree, treeSelectionTarget } from '../treeSelection';

const nft = (id: string, treeId: string) => ({ id, treeId }) as unknown as ProcessedToken;
const signal = (id: string, rootId: string) =>
  ({
    id,
    treeId: '',
    rootId,
    rootType: rootId.startsWith('sig_') ? 'signal' : 'nft',
  }) as unknown as ProcessedToken;

// Tree 5 = NFTs 1, 2; sig_a → 2, sig_b → sig_a (both rooted at 2); sig_r → (self-rooted)
const tokens = [
  nft('1', '5'),
  nft('2', '5'),
  signal('sig_a', '2'),
  signal('sig_b', '2'),
  signal('sig_r', 'sig_r'),
];
const tree5 = new Set(['1', '2']);

describe('isInTree', () => {
  it('counts an NFT by its id', () => {
    expect(isInTree(nft('1', '5'), tree5)).toBe(true);
    expect(isInTree(nft('9', '7'), tree5)).toBe(false);
  });

  it('counts a signal at any depth by the NFT its chain is rooted at', () => {
    expect(isInTree(signal('sig_a', '2'), tree5)).toBe(true);
    expect(isInTree(signal('sig_b', '2'), tree5)).toBe(true);
  });

  it('never counts a signal-rooted chain', () => {
    expect(isInTree(signal('sig_r', 'sig_r'), tree5)).toBe(false);
  });
});

describe('treeSelectionTarget', () => {
  it("is an NFT's own tree, tree 0 included", () => {
    expect(treeSelectionTarget(nft('1', '5'), tokens)).toEqual({ treeId: '5' });
    expect(treeSelectionTarget(nft('3', '0'), tokens)).toEqual({ treeId: '0' });
  });

  it("is the tree of the loaded NFT a signal's chain is rooted at, even two hops down", () => {
    expect(treeSelectionTarget(signal('sig_b', '2'), tokens)).toEqual({ treeId: '5' });
  });

  it('is the root NFT to resolve when that NFT is not loaded on the map', () => {
    expect(treeSelectionTarget(signal('sig_far', '42'), tokens)).toEqual({ rootId: '42' });
  });

  it("resolves a just-minted NFT's placeholder tree by id instead of using tree 0", () => {
    const minted = { id: '7', treeId: '0', blockNumber: '0' } as unknown as ProcessedToken;
    expect(treeSelectionTarget(minted, [minted])).toEqual({ rootId: '7' });
    expect(treeSelectionTarget(signal('sig_m', '7'), [minted])).toEqual({ rootId: '7' });
  });

  it('is null when the chain is rooted at a signal', () => {
    expect(treeSelectionTarget(signal('sig_r', 'sig_r'), tokens)).toBeNull();
  });
});
