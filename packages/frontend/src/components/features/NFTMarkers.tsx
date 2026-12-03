'use client';

import React, { useMemo } from 'react';
import { Marker } from 'react-map-gl/maplibre';
import type { ProcessedToken } from '@/types/mapTypes';
import { TOKEN_COLORS } from '@/utils/tokenColors';
import { pixelsPerMeter } from '@/utils/mapScaling';
import {
  calculateSmokeReach,
  smokeReachToMarqueeWidth,
  processedTokenToSmokeReachInput,
} from '@/utils/norosiObservation';
import MapMarquee from './MapMarquee';
import MapErrorBoundary from './MapErrorBoundary';
import { MAP_MARKER_Z_INDEX } from '@/config/mapMarkerZIndex';

interface NFTMarkersProps {
  tokens: ProcessedToken[];
  currentZoom: number;
  onTokenClick: (tokenId: string, treeId: string) => void;
  dimmedTokenIds?: Set<string> | null;
  isNight?: boolean;
  /**
   * Experiment #169: lineage info (the "Gen N • Tree M" fallback label and the tree-index
   * badge) is reference visualization (C-only). When false (A/B) it is suppressed.
   * Defaults to true (normal app).
   */
  showReferenceVisualization?: boolean;
}

/**
 * Enriched token data with pre-calculated display values.
 * Memoized to prevent recalculation on every render.
 */
interface EnrichedTokenData {
  token: ProcessedToken;
  displayText: string;
  bgColor: string;
  scale: number;
  marqueeWidth: number;
  isSignal: boolean;
  zIndex: number;
}

export default function NFTMarkers({
  tokens,
  currentZoom,
  onTokenClick,
  dimmedTokenIds,
  isNight,
  showReferenceVisualization = true,
}: NFTMarkersProps) {
  // Memoize all token calculations to prevent recalculation on parent re-renders
  // Dependencies: tokens array and currentZoom (which affects scale)
  const enrichedTokens = useMemo<EnrichedTokenData[]>(() => {
    const now = Math.floor(Date.now() / 1000);
    const JUST_POSTED_THRESHOLD_SEC = 5;
    return tokens.map((token) => {
      const smokeReach = calculateSmokeReach(processedTokenToSmokeReachInput(token), now);
      const isSignal = token.id.startsWith('sig_');
      const isJustPosted = isSignal && now - token.createdAtTimestamp < JUST_POSTED_THRESHOLD_SEC;

      return {
        token,
        // Experiment #169: in A/B, suppress the "Gen N • Tree M" lineage fallback.
        displayText:
          token.message ||
          (showReferenceVisualization
            ? `Gen ${token.numericGeneration} • Tree ${token.numericTree}`
            : ''),
        bgColor: TOKEN_COLORS[Math.abs(token.numericColorIndex || 0) % TOKEN_COLORS.length],
        scale: pixelsPerMeter(token.numericLatitude, currentZoom),
        marqueeWidth: smokeReachToMarqueeWidth(smokeReach),
        isSignal,
        zIndex: isJustPosted
          ? MAP_MARKER_Z_INDEX.NFT_JUST_POSTED
          : isSignal
            ? MAP_MARKER_Z_INDEX.SIGNAL_AMBIENT
            : MAP_MARKER_Z_INDEX.NFT_DEFAULT,
      };
    });
  }, [tokens, currentZoom, showReferenceVisualization]);

  return (
    <MapErrorBoundary component="marker" resetKeys={[tokens.length, currentZoom]}>
      {enrichedTokens.map(
        ({ token, displayText, bgColor, scale, marqueeWidth, isSignal, zIndex }) => (
          <Marker
            key={token.id}
            longitude={token.numericLongitude}
            latitude={token.numericLatitude}
            anchor="bottom-right"
            style={{ zIndex }}
          >
            <div
              style={{
                opacity: dimmedTokenIds?.has(token.id) ? 0.35 : 1,
                transition: 'opacity 300ms ease-out',
                ...(isSignal ? { animation: 'signal-pulse 3s ease-in-out infinite' } : {}),
              }}
            >
              <MapMarquee
                text={displayText}
                speed={2}
                width={marqueeWidth}
                gap={0}
                badgeNumber={showReferenceVisualization ? token.numericTreeIndex : undefined}
                scale={scale}
                onActivate={() => onTokenClick(token.id, token.treeId)}
                bgColor={bgColor}
                isNight={isNight}
              />
            </div>
          </Marker>
        ),
      )}
    </MapErrorBoundary>
  );
}
