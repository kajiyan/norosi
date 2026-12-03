import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { AppDispatch, RootState } from '@/lib/store';
import type { ProcessedToken } from '@/types/mapTypes';
import {
  selectSelectedTokenId,
  selectSelectedTreeId,
  selectSelectedTreeTokenIds,
  setSelectedToken,
  clearTreeSelection,
  fetchTreeTokensForSelection,
} from '@/lib/slices/nftMapSlice';
import { tracker } from '@/lib/analytics';
import { isInTree, treeSelectionTarget } from '@/utils/treeSelection';

interface UseMapTokenSelectionParams {
  processedTokens: ProcessedToken[];
  /** The NFT the URL selects (useLinkedToken), or null */
  linkedTokenId?: string | null;
}

/**
 * Handles token/tree selection state, selection of the token the URL names,
 * the selected NFT's tokenId for the URL, and cleanup on unmount.
 */
export function useMapTokenSelection({
  processedTokens,
  linkedTokenId = null,
}: UseMapTokenSelectionParams) {
  const dispatch = useDispatch<AppDispatch>();
  // A link's `?select=` is pending until its token loads and gets selected, or until the
  // user selects or dismisses anything (their choice stands; a token indexed minutes
  // later must not pop open). The URL keeps the parameter meanwhile (useMapNavigation).
  const [linkPending, setLinkPending] = useState(linkedTokenId !== null);

  const selectedTokenId = useSelector(selectSelectedTokenId);
  const selectedTreeId = useSelector(selectSelectedTreeId);
  const selectedTreeTokenIds = useSelector(selectSelectedTreeTokenIds);

  // Select the NFT the URL names, as a tap would (detail panel + its tree), once that
  // exact token is loaded. Not loaded (not indexed yet, filtered out): nothing is selected
  // — never a token nearby — and this keeps waiting for it while the link is pending.
  useEffect(() => {
    if (!linkPending) return;
    const token = processedTokens.find((t) => t.tokenId === linkedTokenId);
    if (!token) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the link is resolved here
    setLinkPending(false);
    dispatch(setSelectedToken(token.id));
    const target = treeSelectionTarget(token, processedTokens);
    dispatch(target ? fetchTreeTokensForSelection(target) : clearTreeSelection());
  }, [linkPending, linkedTokenId, processedTokens, dispatch]);

  // Get selected token as ProcessedToken for detail panel
  const selectedToken = useMemo(() => {
    if (!selectedTokenId) return null;
    return processedTokens.find((t) => t.id === selectedTokenId) ?? null;
  }, [selectedTokenId, processedTokens]);

  // The selected NFT's tokenId for the URL (`?select=`, useMapNavigation): looked up in
  // the store's loaded NFTs, not processedTokens (those follow the viewport, and the
  // selected one can drop out of them while panning). A selected temporary signal is not
  // in that store, so this is null and the URL shows the position. Subscribed to the one
  // string, not the whole token record.
  const selectedNftTokenId = useSelector((state: RootState) =>
    selectedTokenId ? (state.nftMap.tokens[selectedTokenId]?.tokenId ?? null) : null,
  );

  // Compute dimmed token IDs for tree highlight (the tree's NFTs and the temporary signals
  // hanging off them stay bright)
  const dimmedTokenIds = useMemo(() => {
    if (!selectedTreeTokenIds || selectedTreeTokenIds.length === 0) return null;
    const treeSet = new Set(selectedTreeTokenIds);
    const dimmed = new Set<string>();
    for (const t of processedTokens) {
      if (!isInTree(t, treeSet)) dimmed.add(t.id);
    }
    return dimmed;
  }, [selectedTreeTokenIds, processedTokens]);

  // Read at tap time, so handleTokenClick keeps one identity across data refreshes: every
  // map marker is memoized on it and would otherwise re-render on each fetch / signal poll.
  const processedTokensRef = useRef(processedTokens);
  useLayoutEffect(() => {
    processedTokensRef.current = processedTokens;
  }, [processedTokens]);

  // Handle token marker click - opens detail panel and highlights the relay's tree. A
  // temporary signal highlights the tree of the NFT its chain is rooted at (none when the
  // chain has no NFT root); it has no treeId of its own.
  const handleTokenClick = useCallback(
    (tokenId: string, treeId: string) => {
      tracker.track('nft_selected_on_map', { token_id: tokenId, tree_id: treeId });
      setLinkPending(false); // a pending URL selection must not override this
      // First: the selected signal's relay check (useSelectedNFTInRange) reads it
      dispatch(setSelectedToken(tokenId));
      const tokens = processedTokensRef.current;
      const token = tokens.find((t) => t.id === tokenId);
      const target = token ? treeSelectionTarget(token, tokens) : null;
      dispatch(target ? fetchTreeTokensForSelection(target) : clearTreeSelection());
    },
    [dispatch],
  );

  // Handle detail panel close
  const handleDetailPanelClose = useCallback(() => {
    setLinkPending(false); // dismissing also drops a link's pending selection
    dispatch(setSelectedToken(null));
    dispatch(clearTreeSelection());
  }, [dispatch]);

  // Handle map background click - closes detail panel and clears tree highlight
  const handleMapBackgroundClick = useCallback(() => {
    setLinkPending(false); // dismissing also drops a link's pending selection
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
    selectedNftTokenId,
    linkPending,
  };
}
