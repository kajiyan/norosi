import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { AppDispatch } from '@/lib/store';
import type { ProcessedToken } from '@/types/mapTypes';
import {
  selectSelectedTokenId,
  selectSelectedTreeId,
  selectSelectedTreeTokenIds,
  setSelectedToken,
  clearTreeSelection,
  fetchTreeTokensForSelection,
} from '@/lib/slices/nftMapSlice';
import type { URLCoordinates } from '@/hooks/useURLCoordinates';
import { tracker } from '@/lib/analytics';

interface UseMapTokenSelectionParams {
  processedTokens: ProcessedToken[];
  urlCoordinates?: URLCoordinates | null;
  /**
   * Experiment #169: tree fetch + dimming is reference visualization (C-only).
   * When false (conditions A/B, or before the condition resolves) the tree tokens are
   * NOT fetched on click or URL auto-select, so no tree highlight/dimming occurs.
   * Defaults to true (normal app).
   */
  referencesFetchEnabled?: boolean;
}

/**
 * Handles token/tree selection state, auto-selection from URL coordinates,
 * and cleanup on unmount.
 */
export function useMapTokenSelection({
  processedTokens,
  urlCoordinates,
  referencesFetchEnabled = true,
}: UseMapTokenSelectionParams) {
  const dispatch = useDispatch<AppDispatch>();
  const [hasAutoSelectedFromUrl, setHasAutoSelectedFromUrl] = useState(false);

  const selectedTokenId = useSelector(selectSelectedTokenId);
  const selectedTreeId = useSelector(selectSelectedTreeId);
  const selectedTreeTokenIds = useSelector(selectSelectedTreeTokenIds);

  // Auto-select nearest token when navigating via URL coordinates
  useEffect(() => {
    // Experiment #169: do not fetch tree tokens (reference viz) in A/B or pre-resolution.
    if (!referencesFetchEnabled) return;
    if (!urlCoordinates || hasAutoSelectedFromUrl || processedTokens.length === 0) return;

    let nearest: ProcessedToken | null = null;
    let minDist = Infinity;

    for (const token of processedTokens) {
      const dLat = token.numericLatitude - urlCoordinates.latitude;
      const dLng = token.numericLongitude - urlCoordinates.longitude;
      const dist = dLat * dLat + dLng * dLng;
      if (dist < minDist) {
        minDist = dist;
        nearest = token;
      }
    }

    // Threshold: ~111m in degrees squared (0.001° ≈ 111m)
    const THRESHOLD_SQ = 0.001 * 0.001;
    if (nearest && minDist < THRESHOLD_SQ) {
      setHasAutoSelectedFromUrl(true);
      dispatch(fetchTreeTokensForSelection({ treeId: nearest.treeId }));
    }
  }, [urlCoordinates, hasAutoSelectedFromUrl, processedTokens, dispatch, referencesFetchEnabled]);

  // Get selected token as ProcessedToken for detail panel
  const selectedToken = useMemo(() => {
    if (!selectedTokenId) return null;
    return processedTokens.find((t) => t.id === selectedTokenId) ?? null;
  }, [selectedTokenId, processedTokens]);

  // Compute dimmed token IDs for tree highlight
  const dimmedTokenIds = useMemo(() => {
    if (!selectedTreeTokenIds || selectedTreeTokenIds.length === 0) return null;
    const treeSet = new Set(selectedTreeTokenIds);
    const dimmed = new Set<string>();
    for (const t of processedTokens) {
      if (!treeSet.has(t.id)) dimmed.add(t.id);
    }
    return dimmed;
  }, [selectedTreeTokenIds, processedTokens]);

  // Handle token marker click - opens detail panel and highlights tree
  const handleTokenClick = useCallback(
    (tokenId: string, treeId: string) => {
      tracker.track('nft_selected_on_map', { token_id: tokenId, tree_id: treeId });
      dispatch(setSelectedToken(tokenId));
      // Experiment #169: skip the tree fetch (→ no dimming/highlight) in A/B.
      // Detail-panel viewing still works via setSelectedToken above.
      if (referencesFetchEnabled) {
        dispatch(fetchTreeTokensForSelection({ treeId }));
      }
    },
    [dispatch, referencesFetchEnabled],
  );

  // Handle detail panel close
  const handleDetailPanelClose = useCallback(() => {
    dispatch(setSelectedToken(null));
    dispatch(clearTreeSelection());
  }, [dispatch]);

  // Handle map background click - closes detail panel and clears tree highlight
  const handleMapBackgroundClick = useCallback(() => {
    if (selectedTokenId || selectedTreeId) {
      dispatch(setSelectedToken(null));
      dispatch(clearTreeSelection());
    }
  }, [selectedTokenId, selectedTreeId, dispatch]);

  // Close panel and clear tree highlight on unmount (tab switch)
  useEffect(() => {
    return () => {
      dispatch(setSelectedToken(null));
      dispatch(clearTreeSelection());
    };
  }, [dispatch]);

  return {
    selectedTokenId,
    selectedTreeId,
    selectedTreeTokenIds,
    selectedToken,
    dimmedTokenIds,
    handleTokenClick,
    handleDetailPanelClose,
    handleMapBackgroundClick,
  };
}
