/**
 * API type definitions for the NOROSI application.
 *
 * Centralizes EIP-712 type definitions and API response types for type safety
 * across the application. Uses Viem best practices with `as const` for
 * optimal type inference.
 *
 * @see https://viem.sh/docs/actions/wallet/signTypedData
 */

// Import H3Values from canonical location to avoid duplicate exports
import type { H3Values } from '@/utils/h3';

// Re-export for convenience (but don't duplicate the definition)
export type { H3Values };

// ============================================================================
// EIP-712 Domain Constants
// ============================================================================

/**
 * EIP-712 domain name for signature verification.
 * Must match the contract's DOMAIN_NAME.
 */
export const EIP712_DOMAIN_NAME = 'NOROSI' as const;

/**
 * EIP-712 domain version for signature verification.
 * Must match the contract's DOMAIN_VERSION.
 */
export const EIP712_DOMAIN_VERSION = '3' as const;

// ============================================================================
// EIP-712 Type Definitions (Viem best practice: use `as const`)
// ============================================================================

/**
 * Base EIP-712 type fields shared by Mint and MintWithChain.
 *
 * Field order matters for signature verification - must match contract exactly.
 * Using `as const` enables TypeScript to infer literal types for better type checking.
 */
export const EIP712_BASE_FIELDS = [
  { name: 'to', type: 'address' },
  { name: 'latitude', type: 'int256' },
  { name: 'longitude', type: 'int256' },
  { name: 'elevation', type: 'int256' },
  { name: 'colorIndex', type: 'uint256' },
  { name: 'message', type: 'string' },
  { name: 'h3r6', type: 'string' },
  { name: 'h3r8', type: 'string' },
  { name: 'h3r10', type: 'string' },
  { name: 'h3r12', type: 'string' },
  { name: 'nonce', type: 'uint256' },
  // Issue #57: Unix-seconds expiry on the signature. Bounds the replay window.
  { name: 'deadline', type: 'uint256' },
] as const;

/**
 * Additional EIP-712 type fields for chain mint (reference fields).
 * These are inserted after 'to' but before the coordinate fields.
 */
export const EIP712_CHAIN_FIELDS = [
  { name: 'refAddresses', type: 'address[]' },
  { name: 'refTokenIds', type: 'uint256[]' },
] as const;
