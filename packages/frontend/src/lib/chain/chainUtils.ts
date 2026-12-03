/**
 * Chain utilities for consistent chain selection across the application.
 *
 * Centralizes chain ID selection logic to avoid duplication and ensure
 * consistent behavior between frontend and API routes.
 */

import { polygon, polygonAmoy, type Chain } from 'viem/chains';

/**
 * Keyless public RPCs (Issue #438). Each chain object below carries one as its default
 * RPC (`rpcUrls.default.http[0]`). It is used in exactly two cases:
 *
 * 1. The URL handed to a wallet that has to ADD the chain (`wallet_addEthereumChain`).
 *    The wallet, not this page, talks to it from then on.
 * 2. Reads when no keyed URL is configured — a LOCAL setup without an Alchemy key or
 *    `RPC_URL`. Not a supported way to run the browser side: the CSP `connect-src` list
 *    forbids these hosts (the privacy policy names Alchemy as where the browser's chain
 *    reads go), so each browser read is reported as a CSP violation under the default
 *    Report-Only header and is BLOCKED under `CSP_ENFORCE=1` — set
 *    NEXT_PUBLIC_ALCHEMY_API_KEY. Server-side reads (OG image) are not subject to CSP.
 *    Hosted stages never get here: sst.config.ts refuses to deploy stg or production
 *    without the browser-side Alchemy key.
 *
 * Set here instead of relying on viem's chain defaults: the defaults of the installed
 * viem (`polygon-rpc.com`, `rpc-amoy.polygon.technology`) were retired by Polygon in
 * 2026-07, and a wallet refuses to add a chain whose RPC does not answer `eth_chainId`.
 * Both URLs are in ethereum-lists/chains. A public RPC has no uptime guarantee — if one
 * of these stops answering, replace it here.
 */
export const PUBLIC_RPC_URLS = {
  [polygon.id]: 'https://polygon-bor-rpc.publicnode.com',
  [polygonAmoy.id]: 'https://polygon-amoy-bor-rpc.publicnode.com',
} as const;

/** The chain with `url` as its default RPC (`rpcUrls.default.http[0]`). */
export function withRpcUrl(chain: Chain, url: string): Chain {
  return { ...chain, rpcUrls: { ...chain.rpcUrls, default: { http: [url] } } };
}

/** Polygon mainnet / Amoy with a default RPC that answers (see PUBLIC_RPC_URLS). */
export const polygonChain = withRpcUrl(polygon, PUBLIC_RPC_URLS[polygon.id]);
export const polygonAmoyChain = withRpcUrl(polygonAmoy, PUBLIC_RPC_URLS[polygonAmoy.id]);

/**
 * Supported chain IDs in the application
 */
export type SupportedChainId = typeof polygon.id | typeof polygonAmoy.id;

/**
 * Default chain ID when not specified (Polygon Amoy testnet)
 */
export const DEFAULT_CHAIN_ID = polygonAmoy.id;

/**
 * Get the chain ID from environment variable or return default.
 * For use in both client and server contexts.
 */
export function getChainId(): SupportedChainId {
  const envChainId = process.env.NEXT_PUBLIC_CHAIN_ID;
  if (!envChainId) return DEFAULT_CHAIN_ID;

  const parsedId = parseInt(envChainId, 10);

  // Only return if it's a supported chain
  if (parsedId === polygon.id) return polygon.id;
  if (parsedId === polygonAmoy.id) return polygonAmoy.id;

  return DEFAULT_CHAIN_ID;
}

/**
 * Get the Viem chain object for the given chain ID.
 * Used for creating public clients and signing operations.
 *
 * @param chainId - Optional chain ID override. If not provided, uses getChainId()
 * @returns Viem Chain object
 */
export function getChain(chainId?: number): Chain {
  const id = chainId ?? getChainId();

  switch (id) {
    case polygon.id:
      return polygonChain;
    case polygonAmoy.id:
    default:
      return polygonAmoyChain;
  }
}

/**
 * Get the chain name for display purposes.
 *
 * @param chainId - Optional chain ID. If not provided, uses getChainId()
 * @returns Human-readable chain name
 */
export function getChainName(chainId?: number): string {
  const id = chainId ?? getChainId();

  switch (id) {
    case polygon.id:
      return 'Polygon Mainnet';
    case polygonAmoy.id:
    default:
      return 'Polygon Amoy';
  }
}
