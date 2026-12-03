'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Marker, useMap } from 'react-map-gl/maplibre';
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
import { MAP_MARKER_Z_INDEX, SELECTED_TREE_Z_OFFSET } from '@/config/mapMarkerZIndex';
import { isSignalId } from '@/utils/signalId';

/**
 * Marquees stop scrolling below zoom 14, a fixed zoom policy (owner decision 2026-10-16; 15
 * stopped too much): the text is then about 3px (24px × px per meter at zoom 14: ~2.8px at
 * 24°N, ~3.6px at 45°N). They resume only from 14.2, so a pinch hovering around 14 doesn't
 * stop and restart every marquee frame after frame.
 */
const MARQUEE_ANIMATION_MIN_ZOOM = 14;
const MARQUEE_ANIMATION_RESUME_ZOOM = 14.2;

/**
 * Marquees are laid out at 1px per meter; this wrapper scales them to map pixels.
 * Absolutely positioned at the marker's bottom-right so the map marker itself stays 0×0
 * (nothing to re-layout on zoom, no invisible box catching taps).
 */
const SCALE_WRAPPER_STYLE: React.CSSProperties = {
  position: 'absolute',
  right: 0,
  bottom: 0,
  transformOrigin: 'right bottom',
  pointerEvents: 'none',
};

const scaleTransform = (latitude: number, zoom: number) =>
  `scale(${pixelsPerMeter(latitude, zoom)})`;

/** Hands a marker's scale wrapper to NFTMarkers; returns the unregister. */
type RegisterScaleWrapper = (el: HTMLElement, latitude: number) => () => void;

interface NFTMarkersProps {
  tokens: ProcessedToken[];
  /** Only resets the marker error boundary: a zoom retries a crashed marker layer */
  currentZoom: number;
  onTokenClick: (tokenId: string, treeId: string) => void;
  dimmedTokenIds?: Set<string> | null;
  isNight?: boolean;
}

/**
 * Enriched token data with pre-calculated display values.
 * Memoized to prevent recalculation on every render.
 */
interface EnrichedTokenData {
  token: ProcessedToken;
  displayText: string;
  bgColor: string;
  marqueeWidth: number;
  isSignal: boolean;
  zIndex: number;
}

interface MarkerItemProps {
  tokenId: string;
  treeId: string;
  latitude: number;
  longitude: number;
  text: string;
  bgColor: string;
  width: number;
  badgeNumber?: number;
  zIndex: number;
  dimmed: boolean;
  isSignal: boolean;
  isNight?: boolean;
  onTokenClick: (tokenId: string, treeId: string) => void;
  registerScaleWrapper: RegisterScaleWrapper;
}

/**
 * One marker. Memoized on primitive props: every pan frame hands NFTMarkers a new
 * `tokens` array with the same values, and none of the markers should re-render for it.
 * Zoom doesn't reach it either: NFTMarkers writes the scale onto its wrapper directly.
 */
const MarkerItem = React.memo(function MarkerItem({
  tokenId,
  treeId,
  latitude,
  longitude,
  text,
  bgColor,
  width,
  badgeNumber,
  zIndex,
  dimmed,
  isSignal,
  isNight,
  onTokenClick,
  registerScaleWrapper,
}: MarkerItemProps) {
  // React never owns `transform`: NFTMarkers sets it at registration and on every zoom
  const scaleRef = useCallback(
    (el: HTMLDivElement | null) => (el ? registerScaleWrapper(el, latitude) : undefined),
    [registerScaleWrapper, latitude],
  );
  return (
    <Marker longitude={longitude} latitude={latitude} anchor="bottom-right" style={{ zIndex }}>
      <div
        style={{
          opacity: dimmed ? 0.35 : 1,
          transition: 'opacity 300ms ease-out',
          ...(isSignal ? { animation: 'signal-pulse 3s ease-in-out infinite' } : {}),
        }}
      >
        <div ref={scaleRef} style={SCALE_WRAPPER_STYLE}>
          <MapMarquee
            text={text}
            speed={2}
            width={width}
            gap={0}
            badgeNumber={badgeNumber}
            onActivate={() => onTokenClick(tokenId, treeId)}
            bgColor={bgColor}
            isNight={isNight}
          />
        </div>
      </div>
    </Marker>
  );
});

export default function NFTMarkers({
  tokens,
  currentZoom,
  onTokenClick,
  dimmedTokenIds,
  isNight,
}: NFTMarkersProps) {
  const t = useTranslations('Map.marker');
  const { current: mapRef } = useMap();

  // Every marker's scale wrapper and latitude, from the moment React commits it: the map
  // attaches the marker element only later (react-maplibre's passive effect), and a zoom
  // in between must still reach it.
  const [scaleWrappers] = useState(() => new Map<HTMLElement, number>());
  const registerScaleWrapper = useCallback<RegisterScaleWrapper>(
    (el, latitude) => {
      scaleWrappers.set(el, latitude);
      const map = mapRef?.getMap();
      if (map) el.style.transform = scaleTransform(latitude, map.getZoom());
      return () => {
        scaleWrappers.delete(el);
      };
    },
    [mapRef, scaleWrappers],
  );

  // Rescale every marquee inside maplibre's own zoom event — the same frame it moves the
  // markers — instead of re-rendering every marker through React state. Each wrapper's
  // transform is written directly: transform isn't inherited, so only that one element per
  // marker restyles (an inherited CSS variable on the container restyled every element in
  // every marker, ~4× the style work of the old React path).
  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map) return undefined;
    const container = map.getCanvasContainer();
    let stopped = map.getZoom() < MARQUEE_ANIMATION_MIN_ZOOM;
    container.toggleAttribute('data-ofm-lod', stopped);
    const onZoom = () => {
      const zoom = map.getZoom();
      scaleWrappers.forEach((latitude, el) => {
        el.style.transform = scaleTransform(latitude, zoom);
      });
      if (stopped ? zoom >= MARQUEE_ANIMATION_RESUME_ZOOM : zoom < MARQUEE_ANIMATION_MIN_ZOOM) {
        stopped = !stopped;
        container.toggleAttribute('data-ofm-lod', stopped);
      }
    };
    map.on('zoom', onZoom);
    return () => {
      map.off('zoom', onZoom);
      container.removeAttribute('data-ofm-lod');
    };
  }, [mapRef, scaleWrappers]);

  // Memoize all token calculations to prevent recalculation on parent re-renders
  const enrichedTokens = useMemo<EnrichedTokenData[]>(() => {
    const now = Math.floor(Date.now() / 1000);
    const JUST_POSTED_THRESHOLD_SEC = 5;
    return tokens.map((token) => {
      const smokeReach = calculateSmokeReach(processedTokenToSmokeReachInput(token), now);
      const isSignal = isSignalId(token.id);
      const isJustPosted = isSignal && now - token.createdAtTimestamp < JUST_POSTED_THRESHOLD_SEC;

      return {
        token,
        displayText:
          token.message ||
          t('fallback', { generation: token.numericGeneration, tree: token.numericTree }),
        bgColor: TOKEN_COLORS[Math.abs(token.numericColorIndex || 0) % TOKEN_COLORS.length],
        marqueeWidth: smokeReachToMarqueeWidth(smokeReach),
        isSignal,
        zIndex: isJustPosted
          ? MAP_MARKER_Z_INDEX.NFT_JUST_POSTED
          : isSignal
            ? MAP_MARKER_Z_INDEX.SIGNAL_AMBIENT
            : MAP_MARKER_Z_INDEX.NFT_DEFAULT,
      };
    });
  }, [tokens, t]);

  return (
    <MapErrorBoundary component="marker" resetKeys={[tokens.length, currentZoom]}>
      {enrichedTokens.map(({ token, displayText, bgColor, marqueeWidth, isSignal, zIndex }) => {
        // While a tree is selected its markers come to the front; the rest fade
        const dimmed = dimmedTokenIds?.has(token.id) ?? false;
        const inSelectedTree = dimmedTokenIds != null && !dimmed;
        return (
          <MarkerItem
            key={token.id}
            tokenId={token.id}
            treeId={token.treeId}
            latitude={token.numericLatitude}
            longitude={token.numericLongitude}
            text={displayText}
            bgColor={bgColor}
            width={marqueeWidth}
            // A temporary signal has no tree number of its own (its treeIndex is a '0' placeholder)
            badgeNumber={isSignal ? undefined : token.numericTreeIndex}
            zIndex={inSelectedTree ? zIndex + SELECTED_TREE_Z_OFFSET : zIndex}
            dimmed={dimmed}
            isSignal={isSignal}
            isNight={isNight}
            onTokenClick={onTokenClick}
            registerScaleWrapper={registerScaleWrapper}
          />
        );
      })}
    </MapErrorBoundary>
  );
}
