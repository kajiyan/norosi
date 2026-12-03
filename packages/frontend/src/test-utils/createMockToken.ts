import type { Token } from '@/types';

export function createMockToken(overrides: Partial<Token> = {}): Token {
  const { tree: treeOverrides, owner: ownerOverrides, ...rest } = overrides;
  return {
    id: '1',
    tokenId: '100000356789001397891',
    owner: { id: '0x123', address: '0x123', ...ownerOverrides },
    latitude: '35678900',
    longitude: '139767125',
    elevation: '0',
    quadrant: 0,
    colorIndex: '0',
    treeId: '1',
    generation: '1',
    tree: {
      id: 'tree-1',
      treeId: '1',
      maxGeneration: '5',
      totalTokens: '1',
      ...treeOverrides,
    },
    treeIndex: '0',
    h3r6: '86326c2dfffffff',
    h3r8: '88326c2d31fffff',
    h3r10: '8a326c2d3107fff',
    h3r12: '8c326c2d31071ff',
    message: 'test',
    refCount: '0',
    totalDistance: '0',
    maxChildDistance: '0',
    createdAt: '1700000000',
    blockNumber: '14500000',
    transactionHash: '0xabc',
    ...rest,
  };
}
