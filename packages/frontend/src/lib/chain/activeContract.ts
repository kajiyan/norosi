/**
 * Single source of truth for the active deployment's NFT contract address
 * (Issue #174 / #175).
 *
 * Mint execution (`NOROSI_ADDRESS` in `@/contracts`) and `/api/signature` both
 * resolve the contract from the `NEXT_PUBLIC_CONTRACT_ADDRESS` env var that SST
 * injects per stage. OG image generation and item/history URL building must use
 * the SAME source so they never drift onto the hard-coded `CONTRACT_ADDRESSES`
 * map, whose Polygon mainnet entry is the placeholder zero address.
 */

import { getChainId } from './chainUtils';
import { CONTRACT_ADDRESSES, ZERO_ADDRESS } from '@/constants';

/** Loose format check (no checksum enforcement): a 0x-prefixed 20-byte hex string. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * The active deployment's GeoRelationalNFT contract address.
 *
 * Resolution order:
 *  1. `NEXT_PUBLIC_CONTRACT_ADDRESS` when set to a non-zero address — used as-is
 *     (this is the value SST injects: real Mainnet in prod, Amoy in staging).
 *     A set-but-malformed value throws on every chain (a typo must surface, not
 *     silently fall back).
 *  2. When the env var is unset or the zero-address sentinel (the CI/local
 *     placeholder convention), fall back to the committed constant for the
 *     *configured* chain only — never a different chain, so no cross-chain drift.
 *  3. If that constant is also the zero address (Polygon mainnet, until its
 *     address is committed/injected), throw. SST already blocks prod deploys
 *     with an empty/zero `POLYGON_CONTRACT_ADDRESS`, so this is defense-in-depth.
 */
export function getActiveContractAddress(): `0x${string}` {
  const env = process.env.NEXT_PUBLIC_CONTRACT_ADDRESS?.trim();
  if (env && env.toLowerCase() !== ZERO_ADDRESS) {
    if (!ADDRESS_RE.test(env)) {
      throw new Error(`Malformed NEXT_PUBLIC_CONTRACT_ADDRESS: "${env}"`);
    }
    return env as `0x${string}`;
  }

  const chainId = getChainId();
  const fallback =
    CONTRACT_ADDRESSES[chainId as keyof typeof CONTRACT_ADDRESSES]?.GEO_RELATIONAL_NFT;
  if (fallback && fallback.toLowerCase() !== ZERO_ADDRESS) {
    return fallback;
  }

  throw new Error(
    `No contract address for chain ${chainId}: NEXT_PUBLIC_CONTRACT_ADDRESS is unset/zero and ` +
      'no non-zero committed deployment constant exists.',
  );
}
