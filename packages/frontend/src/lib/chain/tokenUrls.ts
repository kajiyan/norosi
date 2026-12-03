/**
 * OpenSea-compliant item/history URL builders (Issue #175).
 *
 * URLs are derived from the *configured* deployment (chain + contract), the same
 * single source of truth as mint execution — NOT from the connected wallet chain
 * or the hard-coded `CONTRACT_ADDRESSES` map (whose Polygon entry is the zero
 * address). Displayed tokens always come from the configured-chain subgraph, so
 * the configured chain is the correct chain for every link.
 */

import { getChain, getChainId } from './chainUtils';
import { getActiveContractAddress } from './activeContract';
// NOTE: use the OpenSea slug map from @/constants ('polygon' / 'amoy'), NOT
// chainUtils.getChainName() which returns display strings like 'Polygon Mainnet'.
import { CHAIN_NAMES } from '@/constants';

/** OpenSea-compliant chain slug for the configured deployment (e.g. 'polygon', 'amoy'). */
export function getActiveChainName(): string {
  return CHAIN_NAMES[getChainId()] || 'amoy';
}

/** `/item/<chain>/<contract>/<tokenId>` for the configured deployment. */
export function buildItemUrl(tokenId: string): string {
  return `/item/${getActiveChainName()}/${getActiveContractAddress()}/${tokenId}`;
}

/** `/history/<chain>/<contract>/<treeId>[#<treeIndex>]` for the configured deployment. */
export function buildHistoryUrl(treeId: string, treeIndex?: string | number): string {
  const base = `/history/${getActiveChainName()}/${getActiveContractAddress()}/${treeId}`;
  // `0` is a valid index — guard on null/undefined, not falsiness.
  return treeIndex != null ? `${base}#${treeIndex}` : base;
}

/** Block-explorer (Polygonscan) NFT page for the configured deployment. */
export function buildExplorerNftUrl(tokenId: string): string {
  const explorer = getChain().blockExplorers?.default;
  // Every configured chain ships one; fail loud rather than emit "undefined/nft/…".
  if (!explorer) throw new Error('No block explorer configured for the active chain');
  return `${explorer.url}/nft/${getActiveContractAddress()}/${tokenId}`;
}
