'use client';

import { useEffect, useRef } from 'react';
import type { MapRef } from 'react-map-gl/maplibre';
import { useSelector } from 'react-redux';
import { selectGpsPosition, type GpsPosition } from '@/lib/slices/sensorSlice';

/** The locate button's flight, however far: it must be seen to start at once. */
const FLY_DURATION_MS = 1500;

/** Whether the camera stands at `[lng, lat]`: a move that runs to its end lands exactly there. */
const isAt = (c: { lng: number; lat: number }, [lng, lat]: [number, number]) =>
  Math.abs(c.lng - lng) < 1e-6 && Math.abs(c.lat - lat) < 1e-6;

interface Options {
  enabled?: boolean;
  fly?: boolean;
  onSyncComplete?: () => void;
}

export function useMapLocationSync(mapRef: React.RefObject<MapRef | null>, opts: Options = {}) {
  const { enabled = true, fly = false, onSyncComplete } = opts;
  const gps = useSelector(selectGpsPosition);
  // The fix last flown to. Every manual fix is a new object, so each one moves the map once,
  // however accurate and whatever its timestamp (the locate button must always answer, even
  // with a cached or coarse fix); a re-run of the effect for any other reason does not.
  const lastGpsRef = useRef<GpsPosition | null>(null);
  // The zoom this hook's move keeps, while it is under way. A flight bows out and back in,
  // so a press during one would otherwise keep the bowed-out zoom (16 → ~12).
  const movingZoomRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || !gps) return;

    // Only center map on manual GPS updates (from button click)
    // Prevent auto-centering during AR continuous tracking
    if (gps.source !== 'manual') return;

    if (gps === lastGpsRef.current) return;
    const map = mapRef.current?.getMap?.();
    if (!map) return;
    lastGpsRef.current = gps;
    const center = [gps.longitude, gps.latitude] as [number, number];

    const zoom = movingZoomRef.current ?? map.getZoom();

    // Not `essential`: with prefers-reduced-motion the map jumps there instead of flying.
    try {
      if (fly) {
        // A fixed length rather than `speed`: by speed, a far trip (a map opened at a shared
        // URL far from the user) took 13 s, with nothing visible for the first few.
        map.flyTo({ center, zoom, duration: FLY_DURATION_MS, curve: 1.2 });
      } else {
        map.easeTo({ center, zoom, duration: 800 });
      }
    } catch {
      return; // the camera refused the fix: nothing moved, nothing to sync
    }

    // Listen only after starting: flyTo/easeTo first stop any move in progress (the
    // requestMapCenter flight of a mint dialog, an earlier press), and stopping fires that
    // move's `moveend` at once — a listener added before would take it for this one's end.
    // A jump (reduced motion) has ended already.
    if (!map.isMoving()) {
      movingZoomRef.current = null;
      onSyncComplete?.();
      return;
    }
    movingZoomRef.current = zoom;
    map.once('moveend', () => {
      movingZoomRef.current = null;
      // Only an arrival syncs. A move stopped part-way (by a newer fix's flight, a drag, a
      // mint dialog's centring) left the map in between — bowed out to ~12 if mid-flight — and
      // a fetch there is a wide, wasted query whose late answer would overwrite the
      // destination's viewport (fetchTokensForViewport keeps no request id). The move that
      // stopped it ends with a moveend of its own, which fetches for where the map stops.
      if (isAt(map.getCenter(), center)) onSyncComplete?.();
    });
  }, [enabled, fly, gps, mapRef, onSyncComplete]);
}
