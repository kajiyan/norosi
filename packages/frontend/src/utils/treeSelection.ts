import type { Token } from '@/types/index';
import type { ProcessedToken } from '@/types/mapTypes';

/**
 * Whether an NFT's tree is not known yet: a just-minted NFT shown before the subgraph has
 * indexed it (blockNumber '0') carries the placeholder treeId '0' — and tree 0 is a real tree.
 */
export function hasPlaceholderTree(token: Pick<Token, 'treeId' | 'blockNumber'>): boolean {
  return token.treeId === '0' && token.blockNumber === '0';
}

/**
 * Whether a token belongs to the tree whose NFT ids are `treeTokenIds`: an NFT in it, or a
 * temporary signal whose relay chain hangs off an NFT in it, at any depth (its rootId).
 * A chain rooted at a signal has a `sig_` rootId, which is in no tree.
 */
export function isInTree(token: ProcessedToken, treeTokenIds: ReadonlySet<string>): boolean {
  return (
    treeTokenIds.has(token.id) || (token.rootId !== undefined && treeTokenIds.has(token.rootId))
  );
}

/**
 * What to fetch to highlight a tree: its id, or an NFT (`rootId`) whose tree the subgraph
 * resolves — one not loaded on the map, or one whose tree isn't known yet.
 */
export type TreeSelectionTarget = { treeId: string } | { rootId: string };

/**
 * The tree to highlight for a tapped marker: an NFT's own tree; for a temporary signal (no
 * treeId of its own), the tree of the NFT its chain is rooted at — taken from that NFT when
 * it is loaded on the map, else resolved by the fetch from the rootId. A just-minted NFT's
 * placeholder tree is resolved by its id too (no highlight until the subgraph has it).
 * Null when the chain has no NFT root.
 */
export function treeSelectionTarget(
  token: ProcessedToken,
  tokens: readonly ProcessedToken[],
): TreeSelectionTarget | null {
  if (token.treeId !== '') {
    return hasPlaceholderTree(token) ? { rootId: token.id } : { treeId: token.treeId };
  }
  if (token.rootType !== 'nft' || !token.rootId) return null;
  const root = tokens.find((t) => t.id === token.rootId);
  return root && !hasPlaceholderTree(root) ? { treeId: root.treeId } : { rootId: token.rootId };
}
