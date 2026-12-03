import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '@/lib/store';
import { updateTokenAccess } from '@/lib/slices/nftMapCacheSlice';

/**
 * Marks the tokens on screen as recently used — the cache cleanup keeps those for
 * MIN_KEEP_TIME_MS. Marked when the map stops moving (so a move that kept the very same
 * tokens on screen still re-marks them) and when what's shown changes while it's still;
 * never mid-move, where each dispatch would re-run every selector.
 */
export function useShownTokenAccess(shownTokens: readonly { id: string }[], isMoving: boolean) {
  const dispatch = useDispatch<AppDispatch>();
  useEffect(() => {
    if (!isMoving && shownTokens.length > 0) {
      dispatch(updateTokenAccess(shownTokens.map((t) => t.id)));
    }
  }, [shownTokens, isMoving, dispatch]);
}
