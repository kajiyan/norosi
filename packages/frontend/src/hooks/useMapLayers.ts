import { useMemo } from 'react';
import type { ProcessedToken } from '@/types/mapTypes';
import {
  calculateObserverVisibility,
  calculateSmokeReach,
  isNightTime,
  processedTokenToSmokeReachInput,
} from '@/utils/norosiObservation';
import { isValidWeatherColorIndex } from '@/config/gpsConfig';
import { TOKEN_COLORS } from '@/utils/tokenColors';
import { createConnectionLines, createGradientSegments } from '@/utils/mapDataTransform';
import { createNFTConnectionLines } from '@/components/features/NFTConnectionLines';
import {
  createVisibilityRangeLayer,
  createSmokeReachLayer,
} from '@/components/features/VisibilityRangeLayer';

interface GpsPosition {
  latitude: number;
  longitude: number;
  source?: string;
}

interface UseMapLayersParams {
  processedTokens: ProcessedToken[];
  currentZoom: number;
  selectedTreeId: string | null;
  selectedTreeTokenIds: string[];
  selectedToken: ProcessedToken | null;
  gpsPosition: GpsPosition | null;
  weatherColorIndex: number | null;
  /**
   * Experiment #169: reference visualization (NFT connection lines) is C-only.
   * When false (conditions A/B) the connection lines — and their upstream
   * computation — are skipped entirely. Defaults to true (normal app).
   */
  showReferenceVisualization?: boolean;
}

/**
 * Computes all deck.gl layers: connection lines, observer visibility range,
 * and smoke reach circle.
 */
export function useMapLayers({
  processedTokens,
  currentZoom,
  selectedTreeId,
  selectedTreeTokenIds,
  selectedToken,
  gpsPosition,
  weatherColorIndex,
  showReferenceVisualization = true,
}: UseMapLayersParams) {
  // Night mode detection
  const isNight = isNightTime();

  // Calculate observer visibility with day/night awareness
  const visibilityRange = useMemo(
    () => calculateObserverVisibility(weatherColorIndex),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [weatherColorIndex, isNight],
  );

  // Observer circle color: weather color when available, gray fallback
  const observerCircleColor = useMemo(() => {
    if (isValidWeatherColorIndex(weatherColorIndex)) {
      return TOKEN_COLORS[weatherColorIndex];
    }
    return '#B2B2B2';
  }, [weatherColorIndex]);

  // Step 1: Calculate connections - only depends on processedTokens.
  // Experiment #169: in conditions A/B the reference network is hidden, so skip the
  // (non-trivial) connection computation entirely upstream.
  const allConnections = useMemo(
    () => (showReferenceVisualization ? createConnectionLines(processedTokens) : []),
    [processedTokens, showReferenceVisualization],
  );

  // Step 2: Calculate gradient segments - only depends on connections
  const allGradientSegments = useMemo(
    () =>
      createGradientSegments(
        allConnections.map((conn) => ({
          ...conn,
          treeId: conn.sourceToken.treeId,
        })),
        24,
      ),
    [allConnections],
  );

  // Step 3: Create deck.gl LineLayer - depends on segments, zoom, and tree selection
  const connectionLayers = useMemo(() => {
    if (!showReferenceVisualization || currentZoom < 10 || allGradientSegments.length === 0) {
      return [];
    }

    if (selectedTreeId && selectedTreeTokenIds?.length) {
      const treeSegments = allGradientSegments.filter((s) => s.treeId === selectedTreeId);
      if (treeSegments.length > 0) {
        const layer = createNFTConnectionLines({
          gradientSegments: treeSegments,
          zoom: currentZoom,
          visible: true,
          layerId: 'nft-connections-tree',
        });
        return layer ? [layer] : [];
      }
      return [];
    }

    const layer = createNFTConnectionLines({
      gradientSegments: allGradientSegments,
      zoom: currentZoom,
      visible: true,
    });
    return layer ? [layer] : [];
  }, [
    allGradientSegments,
    currentZoom,
    selectedTreeId,
    selectedTreeTokenIds,
    showReferenceVisualization,
  ]);

  // Create observer visibility range layer
  const visibilityRangeLayer = useMemo(() => {
    return createVisibilityRangeLayer({
      position: gpsPosition,
      radiusMeters: visibilityRange,
      color: observerCircleColor,
      visible: !!gpsPosition,
    });
  }, [gpsPosition, visibilityRange, observerCircleColor]);

  // Create smoke reach circle for selected token only
  const smokeReachLayer = useMemo(() => {
    if (!selectedToken) return null;
    const now = Math.floor(Date.now() / 1000);
    const reach = calculateSmokeReach(processedTokenToSmokeReachInput(selectedToken), now);
    const tokenColor =
      TOKEN_COLORS[Math.abs(selectedToken.numericColorIndex) % TOKEN_COLORS.length];
    return createSmokeReachLayer({
      circle: {
        position: [selectedToken.numericLongitude, selectedToken.numericLatitude],
        radius: reach,
      },
      color: tokenColor,
    });
  }, [selectedToken]);

  // Combine all deck.gl layers
  const deckLayers = useMemo(() => {
    const layers = [...connectionLayers];
    if (smokeReachLayer) {
      layers.unshift(smokeReachLayer);
    }
    if (visibilityRangeLayer) {
      layers.unshift(visibilityRangeLayer);
    }
    return layers;
  }, [connectionLayers, visibilityRangeLayer, smokeReachLayer]);

  return {
    deckLayers,
    isNight,
    visibilityRange,
    observerCircleColor,
  };
}
