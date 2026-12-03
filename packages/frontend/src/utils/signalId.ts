/**
 * Whether `id` is a temporary signal's id (`sig_<epoch>_<hex>`, minted by
 * lib/dynamodb/signalStore.ts) rather than an NFT's numeric tokenId.
 */
export const isSignalId = (id: string): boolean => id.startsWith('sig_');

/**
 * Whether a post mints an NFT on-chain (true) or posts a temporary signal off-chain (false).
 * Disconnected users can only post signals; relaying a signal in range chains another signal.
 * A signal parent OUT of range is ignored and the post mints an NFT.
 * NewMintModal's submit branch and the Bar center button's look both read this.
 */
export const mintsOnChain = (
  connected: boolean,
  parentId: string | undefined,
  parentInRange: boolean,
): boolean => connected && !(parentInRange && parentId !== undefined && isSignalId(parentId));
