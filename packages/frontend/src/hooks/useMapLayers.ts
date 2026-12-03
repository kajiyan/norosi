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
import {
  createConnectionLines,
  createGradientSegments,
  createSignalPaths,
} from '@/utils/mapDataTransform';
import { isInTree } from '@/utils/treeSelection';
import {
  createNFTConnectionLines,
  createSignalConnectionPaths,
} from '@/components/features/NFTConnectionLines';
import {
  createVisibilityRangeLayer,
  createSmokeReachLayer,
} from '@/components/features/VisibilityRangeLayer';
import { isSignalId } from '@/utils/signalId';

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
}: UseMapLayersParams) {
  // Night by the sun at the observer (device clock until GPS is known)
  const isNight = isNightTime(gpsPosition);

  // Calculate observer visibility with day/night awareness
  const visibilityRange = useMemo(
    () => calculateObserverVisibility(weatherColorIndex, isNight),
    [weatherColorIndex, isNight],
  );

  // Observer circle color: weather color when available, gray fallback
  const observerCircleColor = useMemo(() => {
    if (isValidWeatherColorIndex(weatherColorIndex)) {
      return TOKEN_COLORS[weatherColorIndex];
    }
    return '#B2B2B2';
  }, [weatherColorIndex]);

  // Step 1: Calculate connections - only depends on processedTokens
  const allConnections = useMemo(() => createConnectionLines(processedTokens), [processedTokens]);

  // Step 2: Split the links. NFT links are solid gradient segments, computed once.
  // Links to/from a temporary signal are dashed by the GPU (PathStyleExtension) in their
  // own layer: their paths are computed once too, and a zoom change only moves the line
  // width and the dash-to-width ratio, never the vertex buffers.
  const [nftConnections, signalConnections] = useMemo(() => {
    const withTree = allConnections.map((conn) => ({ ...conn, treeId: conn.sourceToken.treeId }));
    const isSignal = (conn: (typeof withTree)[number]) =>
      isSignalId(conn.sourceToken.id) || isSignalId(conn.targetToken.id);
    return [withTree.filter((c) => !isSignal(c)), withTree.filter(isSignal)];
  }, [allConnections]);
  const nftSegments = useMemo(() => createGradientSegments(nftConnections, 24), [nftConnections]);

  // Only the selected tree's links while a tree is selected
  const treeFilter = selectedTreeId && selectedTreeTokenIds?.length ? selectedTreeId : null;
  const nftData = useMemo(
    () => (treeFilter ? nftSegments.filter((s) => s.treeId === treeFilter) : nftSegments),
    [nftSegments, treeFilter],
  );
  // A temporary signal has no tree of its own: its link belongs to the selected tree when the
  // NFT its chain is rooted at is in it, at any depth — so signal → signal links under that
  // NFT show too.
  const signalLinks = useMemo(() => {
    if (!treeFilter) return signalConnections;
    const inTree = new Set(selectedTreeTokenIds);
    return signalConnections.filter(
      (c) => isInTree(c.sourceToken, inTree) || isInTree(c.targetToken, inTree),
    );
  }, [signalConnections, treeFilter, selectedTreeTokenIds]);
  // No lines below zoom 10, so no paths to build there either
  const showLines = currentZoom >= 10;
  const signalData = useMemo(
    () => (showLines ? createSignalPaths(signalLinks) : []),
    [signalLinks, showLines],
  );

  // Step 3: Create the deck.gl layers - line width follows the zoom (the factories return
  // null for no data)
  const connectionLayers = useMemo(() => {
    if (!showLines) return [];
    const suffix = treeFilter ? '-tree' : '';
    return [
      createNFTConnectionLines({
        gradientSegments: nftData,
        zoom: currentZoom,
        layerId: treeFilter ? 'nft-connections-tree' : 'nft-connection-lines',
      }),
      createSignalConnectionPaths({
        paths: signalData,
        zoom: currentZoom,
        layerId: `signal-connection-lines${suffix}`,
      }),
    ].filter((l) => l !== null);
  }, [nftData, signalData, currentZoom, showLines, treeFilter]);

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
    // Smoke growth is sampled when the inputs change, not on a clock (pre-existing behavior).
    // eslint-disable-next-line react-hooks/purity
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
