'use client';

import { useRef, useEffect } from 'react';
import { captureRasterMap, isAbortError } from '../map/rasterCapture';

interface RasterMapCaptureProps {
  latitude: number;
  longitude: number;
  zoom?: number;
  width?: number;
  height?: number;
  onCaptured: (dataUrl: string) => void;
  onError: (error: string) => void;
}

/**
 * The mint image is composited at 2× (retina) for a crisp texture. Expressed in the
 * shared util's convention that means logical = physical/2 with pixelRatio 2, which
 * reproduces the previous 512px-tile / 1024² output exactly (same tiles, offsets, size).
 */
const MINT_PIXEL_RATIO = 2;

/**
 * RasterMapCapture — captures a map by fetching raster tiles and compositing on a
 * Canvas 2D, avoiding WebGL (unreliable on mobile Safari). Thin wrapper over the shared
 * `captureRasterMap` util. Lenient: partial/total tile-load failure still yields the grey
 * fallback; only validation/canvas/CORS/serialization failures reach `onError`.
 */
export function RasterMapCapture({
  latitude,
  longitude,
  zoom = 16,
  width = 512,
  height = 1024,
  onCaptured,
  onError,
}: RasterMapCaptureProps) {
  const onCapturedRef = useRef(onCaptured);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onCapturedRef.current = onCaptured;
    onErrorRef.current = onError;
  }, [onCaptured, onError]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    captureRasterMap(
      {
        center: [longitude, latitude],
        zoom,
        width: width / MINT_PIXEL_RATIO,
        height: height / MINT_PIXEL_RATIO,
      },
      {
        pixelRatio: MINT_PIXEL_RATIO,
        rasterZoom: zoom, // mint zoom is already a classic-256 slippy zoom (no offset)
        maxMissingVisibleTiles: Number.POSITIVE_INFINITY, // lenient: grey fallback on tile failure
        background: '#e8e8e8',
        signal: controller.signal,
      },
    )
      .then((dataUrl) => {
        if (active && !controller.signal.aborted) onCapturedRef.current(dataUrl);
      })
      .catch((error) => {
        if (!active || controller.signal.aborted || isAbortError(error)) return;
        onErrorRef.current(error instanceof Error ? error.message : 'Map capture failed');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [latitude, longitude, zoom, width, height]);

  return null;
}
