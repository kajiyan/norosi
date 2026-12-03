import { createConnectionLines } from '../mapDataTransform';
import type { ProcessedToken } from '@/types/mapTypes';
import type { TokenReference } from '@/types/index';

/**
 * Helper to create a minimal ProcessedToken for testing connection lines.
 */
function makeToken(
  id: string,
  lat: number,
  lon: number,
  colorIndex = 0,
  overrides: Partial<ProcessedToken> = {},
): ProcessedToken {
  return {
    id,
    tokenId: id,
    owner: { id: `owner-${id}`, address: `0x${id.padStart(40, '0')}` },
    latitude: String(lat * 1_000_000),
    longitude: String(lon * 1_000_000),
    elevation: '0',
    colorIndex: String(colorIndex),
    treeId: 'tree-1',
    generation: '0',
    treeIndex: '0',
    h3r6: '',
    h3r8: '',
    h3r10: '',
    h3r12: '',
    message: '',
    refCount: '0',
    createdAt: '1000',
    blockNumber: '1',
    numericLatitude: lat,
    numericLongitude: lon,
    numericElevation: 0,
    numericColorIndex: colorIndex,
    numericGeneration: 0,
    numericTree: 1,
    numericTreeIndex: 0,
    createdAtTimestamp: 1000,
    firstReferenceAt: null,
    ...overrides,
  } as ProcessedToken;
}

/**
 * Helper to create a TokenReference.
 */
function makeRef(fromId: string, toId: string, isInitialReference?: boolean): TokenReference {
  return {
    id: `ref-${fromId}-${toId}`,
    fromToken: { id: fromId, tokenId: fromId },
    toToken: { id: toId, tokenId: toId },
    distance: '100',
    isInitialReference,
  };
}

describe('createConnectionLines', () => {
  it('should create a connection line for initial referringTo references', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referringTo: [makeRef('a', 'b', true)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(1);
    expect(lines[0].sourceToken.id).toBe('a');
    expect(lines[0].targetToken.id).toBe('b');
  });

  it('should skip non-initial referringTo references (isInitialReference: false)', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referringTo: [makeRef('a', 'b', false)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(0);
  });

  it('should skip referringTo references with undefined isInitialReference', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referringTo: [makeRef('a', 'b', undefined)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(0);
  });

  it('should create a connection line for initial referredBy references', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referredBy: [makeRef('b', 'a', true)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(1);
    expect(lines[0].sourceToken.id).toBe('b');
    expect(lines[0].targetToken.id).toBe('a');
  });

  it('should skip non-initial referredBy references', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referredBy: [makeRef('b', 'a', false)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(0);
  });

  it('should deduplicate connections present in both referringTo and referredBy', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referringTo: [makeRef('a', 'b', true)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1, {
      referredBy: [makeRef('a', 'b', true)],
    });

    const lines = createConnectionLines([tokenA, tokenB]);
    expect(lines).toHaveLength(1);
  });

  it('should handle a mix of initial and non-initial references', () => {
    const tokenA = makeToken('a', 35.0, 139.0, 0, {
      referringTo: [makeRef('a', 'b', true), makeRef('a', 'c', false)],
    });
    const tokenB = makeToken('b', 35.1, 139.1, 1);
    const tokenC = makeToken('c', 35.2, 139.2, 2);

    const lines = createConnectionLines([tokenA, tokenB, tokenC]);
    expect(lines).toHaveLength(1);
    expect(lines[0].targetToken.id).toBe('b');
  });
});
