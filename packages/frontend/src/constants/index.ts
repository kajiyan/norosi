// Network configurations
export const SUPPORTED_CHAINS = {
  POLYGON: 137, // Polygon mainnet
  POLYGON_AMOY: 80002, // Polygon Amoy testnet
} as const;

/** The zero address — used as the "no real contract" sentinel (CI placeholder convention). */
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// Contract addresses. Amoy = V5.0 (2026-11-12): the V2 code (Issue #426 — weather icons drawn
// as paths, swappable renderer), with the 65 tokens of V4.1 (0xE603…5B83) re-minted 1:1.
// GEO_METADATA is the active renderer (replaced once on 2026-11-12 as a setRenderer drill; the
// one deployed with the contract is `initialRenderer` in deployment-amoy-latest.json).
export const CONTRACT_ADDRESSES = {
  [SUPPORTED_CHAINS.POLYGON_AMOY]: {
    GEO_RELATIONAL_NFT: '0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0' as `0x${string}`,
    DATE_TIME: '0x2cFF9Fcf49398D5E30b1d68bF07aC51634e8289D' as `0x${string}`,
    GEO_MATH: '0xDda92e03c44c60C890d9171A618a74Bb2004E66D' as `0x${string}`,
    GEO_METADATA: '0x8e029862eFEF961ef53924cB16b964F31c627a6c' as `0x${string}`,
    NOROSI_ICONS: '0xF94b7e7ED92c48d52E18d8C0fEfFFaBA019889d1' as `0x${string}`,
    FUMI: '0xA0eD60c81544c73bD2bF88C224095d2A73Cb7983' as `0x${string}`,
  },
  [SUPPORTED_CHAINS.POLYGON]: {
    // Mainnet V2 GeoRelationalNFT = 0x9041a95B7257597eF046E9e9a9fE81CB00F07452
    // (2026-11-20, Issue #426; deploy block 97602982; full set in
    // deployment-polygon-latest.json). It holds the 490 tokens of V1
    // (0xCD33d337b5f25f417689E2aB249125DaB8AD90C8, 2026-06-08, deploy block 88135415;
    // deployment-polygon-v1.json), re-minted 1:1; V1 is paused.
    // Intentionally kept as the zero sentinel here: prod resolves the active
    // contract from NEXT_PUBLIC_CONTRACT_ADDRESS (SST-injected), and a zero
    // constant makes a misconfigured/unset env FAIL LOUD rather than silently
    // serve a stale address (Issue #174/#175). Do NOT hard-code the live address.
    GEO_RELATIONAL_NFT: '0x0000000000000000000000000000000000000000' as `0x${string}`,
  },
} as const;

/**
 * Contracts this app used to point at whose tokens were re-minted 1:1 into the
 * active contract (same tokenId = same place and message). An item URL naming
 * one of them — e.g. the on-chain `external_url` of the old contract's tokens,
 * which can never be changed — redirects (307) to the active contract's URL for
 * the same tokenId instead of 404ing (Issue #426, V1 → V2 cutover).
 *
 * List a contract ONLY if every one of its tokens exists under the same tokenId
 * in the active contract. Amoy's earlier redeploys (V3.x → V4.1) started empty,
 * so they do not qualify; V4.1 does (re-minted into V5.0 on 2026-11-12), and so does Mainnet
 * V1 (re-minted into V2, Issue #426). Add the old address in the same PR that repoints the
 * stage to the new contract. If the cutover is rolled back, take the old address
 * out in the commit that restores the pointer, and list the new contract only if
 * it holds nothing but the re-minted tokens (packages/infra/ROLLBACK.md §3.9) —
 * a token first minted there does not exist on the old one, and a later mint at
 * the same place would make the link show someone else's token.
 */
export const LEGACY_CONTRACT_ADDRESSES: Record<number, readonly `0x${string}`[]> = {
  [SUPPORTED_CHAINS.POLYGON]: ['0xCD33d337b5f25f417689E2aB249125DaB8AD90C8'],
  [SUPPORTED_CHAINS.POLYGON_AMOY]: ['0xE6039D476D85098A61Fc7aB60aB78439852C5B83'],
};

// Chain names mapping (OpenSea compliant)
export const CHAIN_NAMES: Record<number, string> = {
  [SUPPORTED_CHAINS.POLYGON]: 'polygon',
  [SUPPORTED_CHAINS.POLYGON_AMOY]: 'amoy',
};

// Note: chain-name display and active-contract resolution live in
// src/lib/chain/ (getActiveChainName / getActiveContractAddress). The legacy
// constants-level chain-name and contract-address helpers were removed
// (Issue #174/#175): the latter returned the placeholder Polygon zero address
// for chain 137, which leaked into item/history URLs. Resolve the active
// contract from NEXT_PUBLIC_CONTRACT_ADDRESS instead.

// Contract limits
/** Maximum token index per tree (0-based, enforced by GeoRelationalNFT.sol) */
export const MAX_TOKEN_INDEX_PER_TREE = 999;

// Storage keys and utilities
export * from './storage';
