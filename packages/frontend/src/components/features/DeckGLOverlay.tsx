'use client';

import { useEffect, useRef } from 'react';
import { useControl, useMap } from 'react-map-gl/maplibre';
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { IControl, Map as MaplibreMap } from 'maplibre-gl';

/**
 * An invisible style layer that marks where deck.gl draws in the MapLibre stack. In
 * interleaved mode deck.gl moves every layer that has no `beforeId` to the very top on each
 * update and each style change, over the map's own overlay layers such as the sight line.
 * Every deck layer is placed before this anchor instead, so layers the map adds after it
 * (the sight line) stay above the connection lines and circles.
 */
export const DECK_LAYERS_ANCHOR_ID = 'deck-layers-anchor';

function ensureAnchor(map: MaplibreMap): void {
  if (map.getLayer(DECK_LAYERS_ANCHOR_ID)) return;
  try {
    map.addLayer({ id: DECK_LAYERS_ANCHOR_ID, type: 'background', layout: { visibility: 'none' } });
  } catch {
    // The style is still loading; the next styledata event adds the anchor.
  }
}

/**
 * DeckGL Overlay component that properly integrates with react-map-gl.
 *
 * CRITICAL: This follows the OFFICIAL recommended pattern from deck.gl documentation:
 * https://deck.gl/docs/api-reference/mapbox/mapbox-overlay
 *
 * The useControl hook ensures:
 * - Overlay is added when map is ready
 * - Overlay is properly removed on unmount
 * - No race conditions between map load and overlay initialization
 *
 * This component MUST be rendered as a child of the <Map> component.
 *
 * Note: MapboxOverlay implements IControl at runtime but TypeScript types
 * from @deck.gl/mapbox don't perfectly align with maplibre-gl's IControl.
 * We use type assertion to bridge this gap.
 */
interface DeckGLOverlayProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  layers: any[];
  onOverlayReady?: (overlay: MapboxOverlay) => void;
}

export function DeckGLOverlay({ layers, onOverlayReady }: DeckGLOverlayProps) {
  const onOverlayReadyRef = useRef(onOverlayReady);
  onOverlayReadyRef.current = onOverlayReady;
  const { current: mapRef } = useMap();

  // Keeps the anchor in the style. Declared before useControl: effects run in order, so this
  // styledata listener is in place before the overlay adds its own with the control, and after
  // a style swap the anchor is back before deck.gl re-adds its layers below it.
  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map) return;
    const onStyleData = () => ensureAnchor(map);
    map.on('styledata', onStyleData);
    onStyleData();
    return () => {
      map.off('styledata', onStyleData);
    };
  }, [mapRef]);

  // Use react-map-gl's useControl hook for proper lifecycle management
  // MapboxOverlay implements IControl interface at runtime, but TypeScript
  // types don't align perfectly with maplibre-gl's IControl definition.
  // We use IControl as the generic type and cast the result to MapboxOverlay.
  const overlay = useControl<IControl>(() => {
    const instance = new MapboxOverlay({
      interleaved: true,
      layers: [],
    });
    // Notify parent that overlay is ready (in next tick to ensure hook completes)
    setTimeout(() => {
      onOverlayReadyRef.current?.(instance);
    }, 0);
    // MapboxOverlay implements onAdd/onRemove at runtime
    return instance as unknown as IControl;
  }) as unknown as MapboxOverlay | undefined;

  // Update layers whenever they change
  useEffect(() => {
    if (!overlay) {
      return;
    }

    try {
      overlay.setProps({
        layers: layers.map((layer) => layer.clone({ beforeId: DECK_LAYERS_ANCHOR_ID })),
      });
    } catch (error) {
      console.error('[DeckGLOverlay] Error updating layers:', error);
      // Fallback to empty layers on error
      overlay.setProps({ layers: [] });
    }
  }, [overlay, layers]);

  // This component doesn't render anything visible itself
  // It just manages the deck.gl overlay as a map control
  return null;
}
