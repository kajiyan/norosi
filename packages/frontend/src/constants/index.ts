// Network configurations
export const SUPPORTED_CHAINS = {
  POLYGON: 137, // Polygon mainnet
  POLYGON_AMOY: 80002, // Polygon Amoy testnet (recommended for testing)
  SEPOLIA: 11155111, // Ethereum Sepolia testnet (legacy - deprecated)
  MAINNET: 1, // Ethereum mainnet
} as const;

/** The zero address — used as the "no real contract" sentinel (CI placeholder convention). */
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// Contract addresses (V4.1 - 2026-06-05 - key-compromise redeploy: the V4.0 owner
// key 0x113E…F22eC was compromised, so the contracts were redeployed under a fresh
// owner/signer. V4.0 (0x2D9a…BBA0) is DEPRECATED — do not use. See Issue #153.)
export const CONTRACT_ADDRESSES = {
  [SUPPORTED_CHAINS.POLYGON_AMOY]: {
    GEO_RELATIONAL_NFT: '0xE6039D476D85098A61Fc7aB60aB78439852C5B83' as `0x${string}`,
    DATE_TIME: '0xcc46A4e032D4ad80e20776cF3Ac6ce6F364a2223' as `0x${string}`,
    GEO_MATH: '0x9280d4356a73C5C34ba859c82790D65D68679Cfb' as `0x${string}`,
    GEO_METADATA: '0xe5C71d552C567C11859057A58Ee173453D16cF91' as `0x${string}`,
    NOROSI_FONT: '0x9db9dC5CDf0138B94Fa8a96DD70fb067b4cB9413' as `0x${string}`,
    FUMI: '0xE6f46AF8C6bB8e359F77185ccC8ad94EbD2989ED' as `0x${string}`,
  },
  [SUPPORTED_CHAINS.POLYGON]: {
    // Mainnet V1 GeoRelationalNFT = 0xCD33d337b5f25f417689E2aB249125DaB8AD90C8
    // (2026-06-08, Issue #153; deploy block 88135415; full set in
    // deployment-polygon-latest.json / CLAUDE.md → "Deployments (Polygon Mainnet - V1)").
    // Intentionally kept as the zero sentinel here: prod resolves the active
    // contract from NEXT_PUBLIC_CONTRACT_ADDRESS (SST-injected), and a zero
    // constant makes a misconfigured/unset env FAIL LOUD rather than silently
    // serve a stale address (Issue #174/#175). Do NOT hard-code the live address.
    GEO_RELATIONAL_NFT: '0x0000000000000000000000000000000000000000' as `0x${string}`,
  },
  [SUPPORTED_CHAINS.SEPOLIA]: {
    // Legacy deployment (deprecated)
    GEO_RELATIONAL_NFT: '0x7b05Ae982330Ab9C3dBbaE47ec1AE8e7a32458b5' as `0x${string}`,
  },
  [SUPPORTED_CHAINS.MAINNET]: {
    // Future Ethereum mainnet deployment
    GEO_RELATIONAL_NFT: '0x0000000000000000000000000000000000000000' as `0x${string}`,
  },
} as const;

// Chain names mapping (OpenSea compliant)
export const CHAIN_NAMES: Record<number, string> = {
  [SUPPORTED_CHAINS.POLYGON]: 'polygon',
  [SUPPORTED_CHAINS.POLYGON_AMOY]: 'amoy',
  [SUPPORTED_CHAINS.SEPOLIA]: 'sepolia',
  [SUPPORTED_CHAINS.MAINNET]: 'ethereum',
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

// App configuration
export const APP_CONFIG = {
  NAME: 'Norosi DApp',
  DESCRIPTION: 'Norosi NFT Frontend Application',
  URL: 'https://norosi.xyz',
} as const;

// API endpoints
export const API_ENDPOINTS = {
  METADATA: '/api/metadata',
  MINT: '/api/mint',
} as const;

// Storage keys and utilities
export * from './storage';
