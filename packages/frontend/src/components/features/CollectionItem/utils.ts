/**
 * CollectionItem utility functions
 * Implements wave rendering rules from Fumi.sol (complete implementation)
 */

import type { Token } from '@/types';

/** Default color index when token.colorIndex is undefined */
const DEFAULT_COLOR_INDEX = 13;

/**
 * Extract parent token data from token.referringTo
 * Returns null if no parent exists or parent data is incomplete
 */
export function getParentData(token: Token): {
  colorIndex: number;
  refCount: number;
} | null {
  const parentRef = token.referringTo?.[0]?.toToken;
  if (!parentRef || !('colorIndex' in parentRef)) {
    return null;
  }
  const parent = parentRef as Token;
  return {
    colorIndex: parseInt(parent.colorIndex, 10),
    refCount: parseInt(parent.refCount || '0', 10),
  };
}

/**
 * Safely parse color index with fallback
 * Uses DEFAULT_COLOR_INDEX (13) when undefined
 */
export function parseColorIndex(colorIndex: string | undefined): number {
  if (colorIndex === undefined || colorIndex === '') {
    return DEFAULT_COLOR_INDEX;
  }
  const parsed = parseInt(colorIndex, 10);
  return isNaN(parsed) ? DEFAULT_COLOR_INDEX : parsed;
}
