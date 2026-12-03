'use client';

/**
 * Phase 5b (data) — the React data bridge for /ar8, a faithful port of `NFTObjects`'s
 * role. It runs inside the /ar8 React tree (under the root Redux + Apollo providers,
 * exactly like `/ar`), calls the SAME production `useNearbyNFTs` (which reads
 * `selectGpsPosition` + `selectVisibleTokens` from Redux, fetches via Apollo, and returns
 * the Venn-filtered, distance-sorted `NearbyNFT[]`), and reports the result UP to the
 * imperative A-Frame placement (`norosiPlacement.setNFTs`). It renders no DOM of its own.
 *
 * The observer-visibility / fetch-radius / maxCount wiring mirrors `NFTObjects` 1:1 so the
 * SAME NFTs that show in `/ar` show in /ar8. GPS reaches Redux from the placement's watch
 * (`dispatch(updateGpsPosition)`), which also auto-triggers the weather fetch
 * (`weatherTriggerMiddleware`) that feeds `observerVisibility`.
 *
 * For on-device testing without real nearby NFTs, ARView8 renders `Ar8NftBridgeSynthetic`
 * INSTEAD (NEXT_PUBLIC_AR8_NFT_SYNTHETIC=1) — that variant does NOT call useNearbyNFTs, so
 * no subgraph fetch happens.
 */

import { useEffect, useMemo } from 'react';
import { useSelector } from 'react-redux';

import { useNearbyNFTs, type NearbyNFT } from '@/hooks/useNearbyNFTs';
import { selectWeatherColorIndex } from '@/lib/slices/weatherSlice';
import { isMobileDevice } from '@/hooks/useVideoStream';
import {
  calculateObserverVisibility,
  isNightTime,
  NOROSI_OBSERVATION_CONFIG,
} from '@/utils/norosiObservation';

export interface Ar8NftBridgeProps {
  /** Called whenever the nearby-NFT set changes; the placement renders the diff. */
  onNfts: (nfts: NearbyNFT[]) => void;
}

// Mirror NFTObjects' maxCount: mobile caps at 10 (iPhone Safari WebContent kill), desktop
// 50, env-overridable for tuning.
const ENV_OVERRIDE_MAX_NFTS = Number.parseInt(process.env.NEXT_PUBLIC_AR_DEBUG_MAX_NFTS ?? '', 10);
const MAX_COUNT = ENV_OVERRIDE_MAX_NFTS > 0 ? ENV_OVERRIDE_MAX_NFTS : isMobileDevice() ? 10 : 50;

export default function Ar8NftBridge({ onNfts }: Ar8NftBridgeProps) {
  const weatherColorIndex = useSelector(selectWeatherColorIndex);
  const isNight = isNightTime();
  const observerVisibility = useMemo(
    () => calculateObserverVisibility(weatherColorIndex),
    // isNight participates so the visibility recomputes at the day/night boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [weatherColorIndex, isNight],
  );
  const fetchRadius = observerVisibility + NOROSI_OBSERVATION_CONFIG.MAX_SMOKE_REACH;

  const { nfts } = useNearbyNFTs({
    radiusMeters: fetchRadius,
    observerVisibility,
    maxCount: MAX_COUNT,
  });

  useEffect(() => {
    onNfts(nfts);
  }, [nfts, onNfts]);

  return null;
}
