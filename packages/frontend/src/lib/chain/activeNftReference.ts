/**
 * Binds `/item/[chain]/[address]/[tokenId]` route params to the ACTIVE
 * deployment before any UI exposes them as copyable / wallet-importable facts.
 *
 * Why: the item page loads token data from the active-chain subgraph by
 * tokenId alone, so without this check a crafted URL with a foreign
 * chain/contract still renders a real NOROSI token — and the copy rows /
 * "Add to MetaMask" button would then present an attacker's contract address
 * as if it were this NFT's. Both the page body and `generateMetadata` (OG
 * previews) must 404 such URLs (Issue #178-adjacent hardening).
 *
 * Error semantics are deliberately split:
 * - User-input mismatch (chain / address / tokenId) → `null` → caller 404s.
 * - Deployment misconfiguration (`getActiveContractAddress()` throw: unset /
 *   zero / malformed contract env) → the throw PROPAGATES → 500. Do not catch
 *   it here: #174/#175 made that failure fail-loud on purpose, and converting
 *   it to a 404 would disguise a broken stage as "token not found".
 */

import { getChainId, getChainName } from './chainUtils';
import { buildItemUrl, getActiveChainName } from './tokenUrls';
import { getActiveContractAddress } from './activeContract';
import { isValidEncodedTokenId } from '@/lib/validation/encodedTokenId';
import { LEGACY_CONTRACT_ADDRESSES } from '@/constants';

/**
 * The active deployment's identity for one NFT, in canonical form.
 * Every field comes from the configured deployment (or the canonicality checks
 * below) — never from raw route params — so consumers can trust it verbatim.
 */
export interface ActiveNftReference {
  chainId: number;
  /** Hex chainId for `wallet_switchEthereumChain`, e.g. '0x13882'. */
  hexChainId: `0x${string}`;
  /** URL segment slug (`CHAIN_NAMES`), e.g. 'polygon' | 'amoy'. */
  chainSlug: string;
  /** Human-readable name for toasts, e.g. 'Polygon Amoy'. */
  chainLabel: string;
  /** Active deployment's contract address (canonical casing). */
  contractAddress: `0x${string}`;
  /** Canonical decimal token id (no leading zeros; structurally valid). */
  tokenId: string;
}

// Canonical decimal: digits only, no sign, no leading zeros ('0' itself is
// valid — encodeTokenId(0,0) = 0). Leading-zero variants are numerically equal
// but would bypass string-keyed subgraph lookups and duplicate URLs, so the
// route rejects them (isValidEncodedTokenId alone accepts them by design).
const CANONICAL_DECIMAL_RE = /^(0|[1-9]\d*)$/;

/**
 * The part of an item URL that does not depend on which contract it names: the chain must be
 * the active one, and the token id a canonical decimal that decodes to coordinates. One rule
 * for the item page and for the legacy redirect.
 */
function namesActiveChainAndValidTokenId(
  chainParam: string,
  tokenIdParam: string,
  activeChainSlug: string,
): boolean {
  // Non-active chains (including formerly-supported ones like sepolia) are a
  // mismatch by definition — each stage ships exactly one chain.
  return (
    chainParam.toLowerCase() === activeChainSlug &&
    CANONICAL_DECIMAL_RE.test(tokenIdParam) &&
    isValidEncodedTokenId(tokenIdParam)
  );
}

/**
 * Resolve route params against the active deployment.
 *
 * @returns the canonical {@link ActiveNftReference}, or `null` when the params
 *   don't name the active deployment's contract on the active chain with a
 *   canonical, structurally-valid token id (→ caller should `notFound()`).
 * @throws when the deployment itself is misconfigured (see module docblock).
 */
export function resolveActiveItemNftReference(
  chainParam: string,
  addressParam: string,
  tokenIdParam: string,
): ActiveNftReference | null {
  // Resolve the deployment FIRST so a misconfigured stage fails loud on every
  // item-route request, not only on ones whose params happen to match.
  const contractAddress = getActiveContractAddress();
  const chainId = getChainId();
  const chainSlug = getActiveChainName();

  if (!namesActiveChainAndValidTokenId(chainParam, tokenIdParam, chainSlug)) return null;
  if (addressParam.toLowerCase() !== contractAddress.toLowerCase()) return null;

  return {
    chainId,
    hexChainId: `0x${chainId.toString(16)}` as `0x${string}`,
    chainSlug,
    chainLabel: getChainName(chainId),
    contractAddress,
    tokenId: tokenIdParam,
  };
}

/**
 * Where an item URL that names a LEGACY contract should redirect.
 *
 * The on-chain `external_url` of a replaced contract's tokens points at
 * `/item/<chain>/<old contract>/<tokenId>` forever. When that contract's tokens
 * were re-minted 1:1 into the active one ({@link LEGACY_CONTRACT_ADDRESSES}),
 * the same tokenId is the same NFT, so the link should land on it.
 *
 * This never widens what the item page renders: the result is a URL for the
 * ACTIVE contract, which then goes through {@link resolveActiveItemNftReference}
 * like any other request. A foreign (unlisted) address still gets `null` → 404.
 *
 * @param legacyAddresses Injectable for tests; defaults to the active chain's list.
 * @returns `/item/<active chain>/<active contract>/<tokenId>` (no locale prefix),
 *   or `null` when the params don't name a listed legacy contract on the active
 *   chain with a canonical, structurally-valid token id.
 * @throws when the deployment itself is misconfigured (same as the resolver above).
 */
export function resolveLegacyItemRedirectPath(
  chainParam: string,
  addressParam: string,
  tokenIdParam: string,
  legacyAddresses: readonly string[] = LEGACY_CONTRACT_ADDRESSES[getChainId()] ?? [],
): string | null {
  const contractAddress = getActiveContractAddress();
  const chainSlug = getActiveChainName();

  // The same chain / token id rule as the item page itself: a redirect must never point at a
  // URL that page would then answer with 404.
  if (!namesActiveChainAndValidTokenId(chainParam, tokenIdParam, chainSlug)) return null;
  const address = addressParam.toLowerCase();
  // The active contract is never "legacy" (a stale list entry must not redirect to itself).
  if (address === contractAddress.toLowerCase()) return null;
  if (!legacyAddresses.some((legacy) => legacy.toLowerCase() === address)) return null;

  // The one place that knows the item URL shape, so the redirect target cannot drift from it.
  return buildItemUrl(tokenIdParam);
}
