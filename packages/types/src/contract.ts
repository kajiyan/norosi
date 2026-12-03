/**
 * Contract Types for GeoRelationalNFT (NOROSI)
 *
 * These types represent the on-chain data structures and interfaces
 * for interacting with the GeoRelationalNFT smart contract.
 */

import type { Address, Hex } from 'viem';

// ============================================================================
// Core Contract Types
// ============================================================================

/**
 * Geographic coordinates in contract format (millionths of a degree)
 * - 35.6789° → 35,678,900
 * - -74.0060° → -74,006,000
 */
export type ContractCoordinate = bigint;

/**
 * Decoded token data (as returned by `decodeTokenId`).
 *
 * `latitude` and `longitude` are signed int256 values in millionths of a degree
 * (35.6789° → 35,678,900). The sign is carried by the tokenId quadrant (bit 0 =
 * latitude < 0, bit 1 = longitude < 0); a 0 value is non-negative and sets neither
 * sign bit. Convert to decimal degrees with `contractToDegrees()` (see utils.ts).
 */
export interface DecodedTokenData {
  latitude: ContractCoordinate;
  longitude: ContractCoordinate;
  elevation: bigint;
  colorIndex: bigint;
  tree: bigint;
  generation: bigint;
  quadrant: bigint;
}

/**
 * ERC-5521 Reference structure
 * Represents a reference to another token
 */
export interface Reference {
  contractAddress: Address;
  tokenId: bigint;
}

/**
 * H3 geospatial index parameters (4-level structure)
 */
export interface H3Params {
  h3r6: string; // ~3.2 km hexagons (city-level)
  h3r8: string; // ~0.5 km hexagons (district-level)
  h3r10: string; // ~0.07 km hexagons (street-level)
  h3r12: string; // ~0.01 km hexagons (building-level)
}

/**
 * Metadata result from GeoMetadata contract
 */
export interface MetadataResult {
  latStr: string;
  lonStr: string;
  elevStr: string;
  distanceStr: string;
  attributes: string;
  isRare: boolean;
}

// ============================================================================
// Minting Parameters
// ============================================================================

/**
 * Owner-only `mint(...)` parameters.
 *
 * The owner-only entrypoint mints to `_msgSender()` (the contract owner), so there is
 * NO recipient (`to`) argument. Mirrors the V1 ABI:
 * `mint(latitude, longitude, elevation, colorIndex, message, h3)`.
 */
export interface MintParams {
  latitude: ContractCoordinate;
  longitude: ContractCoordinate;
  elevation: bigint;
  colorIndex: bigint;
  message: string;
  h3: H3Params;
}

/**
 * Owner-only `mintWithChain(...)` parameters — adds ERC-5521 references.
 * Mirrors `mintWithChain(refAddresses, refTokenIds, latitude, longitude, elevation, colorIndex, message, h3)`.
 */
export interface MintWithChainParams extends MintParams {
  refAddresses: Address[];
  refTokenIds: bigint[];
}

/**
 * EIP-712 signed mint parameters (end-user path) — `signedMint(...)`.
 *
 * Adds the recipient `to`, the signature `deadline` (Issue #57; on-chain `uint256`,
 * unix seconds), and the `signature`. Mirrors:
 * `signedMint(to, latitude, longitude, elevation, colorIndex, message, h3, deadline, signature)`.
 */
export interface SignedMintParams extends MintParams {
  to: Address;
  deadline: bigint;
  signature: Hex;
}

/**
 * EIP-712 signed mint with ERC-5521 references — `signedMintWithChain(...)`.
 *
 * Composes the chain fields (`MintWithChainParams`) and the signed fields
 * (`SignedMintParams`); both share the `MintParams` geo base. Mirrors:
 * `signedMintWithChain(to, refAddresses, refTokenIds, latitude, longitude, elevation, colorIndex, message, h3, deadline, signature)`.
 */
export interface SignedMintWithChainParams extends MintWithChainParams, SignedMintParams {}

// ============================================================================
// Contract Events
// ============================================================================

/**
 * FumiMinted event parameters
 */
export interface FumiMintedEvent {
  tokenId: bigint;
  to: Address;
  from: Address;
  text: string;
  h3r6: string;
  h3r8: string;
  h3r10: string;
  h3r12: string;
}

/**
 * UpdateNode event parameters (ERC-5521)
 */
export interface UpdateNodeEvent {
  contractAddr: Address;
  tokenId: bigint;
  referAddresses: Address[];
  referTokenIds: bigint[];
}

/**
 * MetadataUpdate event parameters (ERC-4906)
 */
export interface MetadataUpdateEvent {
  tokenId: bigint;
}

/**
 * BatchMetadataUpdate event parameters (ERC-4906)
 */
export interface BatchMetadataUpdateEvent {
  fromTokenId: bigint;
  toTokenId: bigint;
}

// ============================================================================
// Contract Read Functions Return Types
// ============================================================================

/**
 * An H3 cell index (resolution 6/8/10/12) as a hex string.
 *
 * NOTE: H3 indices are NOT stored in contract state and are NOT part of tokenURI, so
 * there is no on-chain getter for them. They are emitted in the `FumiMinted` event log
 * (read via RPC `getLogs`, or the subgraph, which this app uses to index them).
 */
export type H3Index = string;

/**
 * A token's message string. The on-chain getter is `textOf(tokenId)` (there is no
 * `getMessage`); the same text is emitted in the `FumiMinted` event and rendered into
 * the tokenURI SVG.
 */
export type TokenMessage = string;

/**
 * Result from referredOf function
 */
export interface ReferredOfResult {
  addresses: Address[];
  tokenIds: bigint[];
}

/**
 * Result from tokenURI function
 */
export type TokenURI = string;

// ============================================================================
// Coordinate Helper Types
// ============================================================================

// GeoCoordinate is defined in shared.ts (single source of truth)
// Re-exported from index.ts as GeoCoordinate

/**
 * Quadrant encoding for tokenId
 * - 0: (+lat, +lon) - NE quadrant
 * - 1: (-lat, +lon) - SE quadrant
 * - 2: (+lat, -lon) - NW quadrant
 * - 3: (-lat, -lon) - SW quadrant
 */
export type Quadrant = 0 | 1 | 2 | 3;

/**
 * Token ID structure breakdown
 * tokenId = quadrant × 10^20 + |latitude| × 10^10 + |longitude|
 */
export interface TokenIdStructure {
  quadrant: Quadrant;
  latitude: ContractCoordinate;
  longitude: ContractCoordinate;
  tokenId: bigint;
}

// ============================================================================
// Helper Function Types
// ============================================================================

/**
 * Convert degrees to contract format (millionths)
 */
export type DegreesToContract = (degrees: number) => ContractCoordinate;

/**
 * Convert from contract format to degrees
 */
export type ContractToDegrees = (contractValue: ContractCoordinate) => number;

/**
 * Encode coordinates into tokenId
 */
export type EncodeTokenId = (latitude: ContractCoordinate, longitude: ContractCoordinate) => bigint;

/**
 * Decode tokenId into coordinates and metadata
 */
export type DecodeTokenId = (tokenId: bigint) => Promise<DecodedTokenData>;

// ============================================================================
// Contract Configuration
// ============================================================================

/**
 * Contract deployment information
 */
export interface ContractDeployment {
  chainId: number;
  contractAddress: Address;
  dateTime: Address;
  geoMath: Address;
  geoMetadata: Address;
  fumi: Address;
  blockNumber: bigint;
  deploymentDate: string;
}

/**
 * Network-specific deployments
 */
export interface NetworkDeployments {
  sepolia?: ContractDeployment;
  amoy?: ContractDeployment;
  mainnet?: ContractDeployment;
}

// ============================================================================
// Error Types
// ============================================================================

/**
 * Contract custom errors
 */
export type ContractError =
  | 'InvalidCoordinates'
  | 'InvalidElevation'
  | 'InvalidColorIndex'
  | 'InvalidH3Index'
  | 'TokenDoesNotExist'
  | 'NotTokenOwner'
  | 'TooManyTokensInTree'
  | 'InvalidGeneration'
  | 'InvalidSignature'
  | 'NonceAlreadyUsed'
  | 'ContractPaused';

/**
 * Contract error with details
 */
export interface ContractErrorDetails {
  error: ContractError;
  message: string;
  data?: unknown;
}

// ============================================================================
// Constants
// ============================================================================
