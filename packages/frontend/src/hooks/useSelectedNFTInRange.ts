'use client';

import { useMemo } from 'react';
import { useSelector } from 'react-redux';
import { selectGpsPosition } from '@/lib/slices/sensorSlice';
import { selectProcessedSelectedToken, selectSelectedTokenId } from '@/lib/slices/nftMapSlice';
import { selectProcessedSelectedSignal } from '@/lib/slices/signalSlice';
import { selectWeatherColorIndex } from '@/lib/slices/weatherSlice';
import {
  calculateObserverVisibility,
  calculateSmokeReach,
  isObservable,
  isNightTime,
  processedTokenToSmokeReachInput,
} from '@/utils/norosiObservation';
import { haversineDistance } from '@/utils/gpsUtils';
import type { ProcessedToken } from '@/types/mapTypes';

export interface UseSelectedNFTInRangeResult {
  /** Whether the selected NFT is within observable range (Venn diagram model) */
  isInRange: boolean;
  /** The selected token (processed with numeric coordinates) */
  selectedToken: ProcessedToken | null;
  /** The selected token's ID */
  selectedTokenId: string | null;
  /** Distance to selected token in meters (null if no GPS or no token) */
  distance: number | null;
  /** Observer visibility range in meters (r_observer) */
  observerRange: number;
  /** Smoke reach of selected token in meters (r_smoke), null if no token */
  smokeReach: number | null;
  /** Whether it is currently nighttime */
  isNightMode: boolean;
}

/**
 * Hook to determine if the currently selected NFT is within observable range.
 *
 * Uses the Venn diagram model: observable when distance ≤ r_observer + r_smoke
 * - r_observer: weather + day/night dependent (Koschmieder/Allard)
 * - r_smoke: token attributes dependent (Briggs plume rise)
 */
export function useSelectedNFTInRange(): UseSelectedNFTInRangeResult {
  const gpsPosition = useSelector(selectGpsPosition);
  const selectedNFT = useSelector(selectProcessedSelectedToken);
  const selectedSignal = useSelector(selectProcessedSelectedSignal);
  const selectedToken = selectedSignal ?? selectedNFT;
  const selectedTokenId = useSelector(selectSelectedTokenId);
  const colorIndex = useSelector(selectWeatherColorIndex);

  // Sun position at the observer; also invalidates the memo at the day/night boundary
  const isNightMode = isNightTime(gpsPosition);

  return useMemo(() => {
    // Smoke growth is sampled when the inputs change, not on a clock (pre-existing behavior).
    // eslint-disable-next-line react-hooks/purity
    const now = Math.floor(Date.now() / 1000);
    const observerRange = calculateObserverVisibility(colorIndex, isNightMode);

    // No GPS position - can't determine range
    if (!gpsPosition) {
      return {
        isInRange: false,
        selectedToken,
        selectedTokenId,
        distance: null,
        observerRange,
        smokeReach: null,
        isNightMode,
      };
    }

    // No selected token
    if (!selectedToken) {
      return {
        isInRange: false,
        selectedToken: null,
        selectedTokenId: null,
        distance: null,
        observerRange,
        smokeReach: null,
        isNightMode,
      };
    }

    // Calculate smoke reach for this token
    const smokeReach = calculateSmokeReach(processedTokenToSmokeReachInput(selectedToken), now);

    // Calculate distance using haversine formula
    const distance = haversineDistance(
      { latitude: gpsPosition.latitude, longitude: gpsPosition.longitude },
      { latitude: selectedToken.numericLatitude, longitude: selectedToken.numericLongitude },
    );

    const isInRange = isObservable(distance, observerRange, smokeReach);

    return {
      isInRange,
      selectedToken,
      selectedTokenId,
      distance,
      observerRange,
      smokeReach,
      isNightMode,
    };
  }, [gpsPosition, selectedToken, selectedTokenId, colorIndex, isNightMode]);
}
