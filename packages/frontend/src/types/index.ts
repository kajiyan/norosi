// GraphQL/Subgraph types (V3.1)

/**
 * Tree entity from Subgraph
 * Contains tree-level metadata including max generation for skeleton height calculation
 */
export interface TokenTree {
  id: string;
  treeId: string;
  maxGeneration: string; // BigInt as string
  totalTokens: string; // BigInt as string
}

export interface Token {
  id: string;
  tokenId: string;
  owner: {
    id: string;
    address: string;
  };
  latitude: string;
  longitude: string;
  elevation: string;
  quadrant: number;
  colorIndex: string; // GraphQL BigInt is serialized as string
  treeId: string;
  generation: string;
  tree: TokenTree;
  treeIndex: string;
  h3r6: string;
  h3r8: string;
  h3r10: string;
  h3r12: string;
  message: string;
  refCount: string;
  totalDistance: string;
  maxChildDistance: string;
  referringTo?: TokenReference[];
  referredBy?: TokenReference[];
  createdAt: string;
  blockNumber: string;
  transactionHash: string;
}

export interface TokenReference {
  id: string;
  fromToken:
    | Token
    | {
        id: string;
        tokenId: string;
      };
  toToken:
    | Token
    | {
        id: string;
        tokenId: string;
      };
  distance: string;
  /** True if this is the initial/primary reference in the chain */
  isInitialReference?: boolean;
  /** Unix timestamp when reference was created (from blockchain) */
  createdAt?: string;
}

// Ephemeral Signal (24-hour, wallet-less, DynamoDB-backed)
/** Signal time-to-live in seconds (24 hours) */
export const SIGNAL_TTL_SECONDS = 86400;

export interface Signal {
  signalId: string;
  latitude: number; // millionths of a degree (same as Token)
  longitude: number;
  quadrant: number;
  h3r6: string;
  h3r8: string;
  h3r10: string;
  h3r12: string;
  message: string;
  colorIndex: 13;
  parentId?: string;
  parentType?: 'nft' | 'signal';
  rootId: string;
  rootType: 'nft' | 'signal';
  createdAt: number; // unix seconds
  expiresAt: number; // unix seconds
}

// Re-export API types (EIP-712, signature response, etc.)
export * from './api';
