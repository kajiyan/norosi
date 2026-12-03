'use client';

/**
 * Phase 5c (tap) — the NFTDetailPanel overlay for /ar8, a faithful port of `/ar`'s
 * selection → detail flow. The placement dispatches `setSelectedToken(entityId)` when a
 * Norosi is tapped (8frame cursor/raycaster → `click`); this overlay reads the SAME Redux
 * selection (`selectProcessedSelectedToken`) and renders the SAME `NFTDetailPanel`, closing
 * via `setSelectedToken(null)` — identical to ARView's wiring. It renders inside ARView8's
 * container, which sits ABOVE the engine's body-level `<a-scene>` host with
 * pointer-events disabled by the route's <main> (taps must reach the canvas for the
 * Norosi tap to work); the `contents` wrapper opts the panel back in by inheritance,
 * while the panel's own hidden state (`pointer-events-none` + `inert`) still applies.
 */

import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { NFTDetailPanel } from '@/components/features/NFTDetailPanel';
import { selectProcessedSelectedToken, setSelectedToken } from '@/lib/slices/nftMapSlice';

export default function Ar8DetailOverlay() {
  const dispatch = useDispatch();
  const token = useSelector(selectProcessedSelectedToken);

  // Clear the (global) selection when leaving /ar8 — the overlay unmounts on route teardown,
  // mirroring ARView's unmount cleanup, so a tap here doesn't leave a stale selectedTokenId
  // for the map / other views (Codex).
  useEffect(
    () => () => {
      dispatch(setSelectedToken(null));
    },
    [dispatch],
  );

  return (
    <div className="contents pointer-events-auto">
      <NFTDetailPanel token={token} onClose={() => dispatch(setSelectedToken(null))} />
    </div>
  );
}
