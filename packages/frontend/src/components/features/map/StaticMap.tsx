'use client';

import React, { useEffect, useState, useMemo, memo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useMapCapture } from './useMapCapture';
import { Skeleton } from '@/components/ui/Skeleton';
import { isAbortError } from './rasterCapture';
import {
  MAP_CONFIG,
  calculateAspectRatioHeight,
  createContainerStyles,
  effectivePixelRatio,
  generateCacheKey,
  isValidAspectRatio,
} from './utils';

interface StaticMapProps {
  center: [number, number];
  zoom: number;
  aspectRatio?: string;
  width?: number;
  height?: number;
  className?: string;
  bearing?: number;
  pitch?: number;
  onLoad?: () => void;
  onError?: (error: Error) => void;
}

/**
 * One atomic state for the map image. A new capture wholly replaces the prior state,
 * so returning to a previous key (A→B→A) cannot resurrect A's old `loaded`/`error`.
 */
type MapImageState =
  | { status: 'idle' }
  | { status: 'loading'; requestKey: string; url?: string }
  | { status: 'loaded'; requestKey: string; url: string }
  | { status: 'error'; requestKey: string; error: Error };

const StaticMap: React.FC<StaticMapProps> = memo(
  ({
    center,
    zoom,
    aspectRatio = MAP_CONFIG.DEFAULT_ASPECT_RATIO,
    width = 800,
    height,
    className = '',
    bearing,
    pitch,
    onLoad,
    onError,
  }) => {
    const t = useTranslations('Map.staticMap');
    const { captureMap, isReady } = useMapCapture();
    const [state, setState] = useState<MapImageState>({ status: 'idle' });
    const [isVisible, setIsVisible] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    // Validate aspect ratio
    if (!isValidAspectRatio(aspectRatio)) {
      throw new Error(`Invalid aspect ratio: ${aspectRatio}. Expected format: "width/height"`);
    }

    const calculatedHeight = useMemo(() => {
      if (height) return height;
      return calculateAspectRatioHeight(width, aspectRatio);
    }, [aspectRatio, width, height]);

    const containerStyles = useMemo(
      () => createContainerStyles(aspectRatio, height, className),
      [aspectRatio, height, className],
    );

    const altText = t('alt', { lat: center[1], lng: center[0], zoom });

    // Read the effective DPR once for this instance; pass it through so the provider
    // never re-reads it (single source → StaticMap's key matches the provider's cache key).
    const pixelRatio = useMemo(() => effectivePixelRatio(), []);

    const centerLng = center[0];
    const centerLat = center[1];

    // Normalized options + the single render-time key both StaticMap and the provider use.
    const captureOptions = useMemo(
      () => ({
        center: [centerLng, centerLat] as [number, number],
        zoom,
        width,
        height: calculatedHeight,
        bearing,
        pitch,
        pixelRatio,
      }),
      [centerLng, centerLat, zoom, width, calculatedHeight, bearing, pitch, pixelRatio],
    );
    const currentKey = useMemo(() => generateCacheKey(captureOptions), [captureOptions]);

    // Stable callback refs
    const onLoadRef = useRef(onLoad);
    const onErrorRef = useRef(onError);
    useEffect(() => {
      onLoadRef.current = onLoad;
      onErrorRef.current = onError;
    }, [onLoad, onError]);

    // Which requestKey has already fired its public onLoad/onError (fire-once per request).
    const firedRef = useRef<{ load: string | null; error: string | null }>({
      load: null,
      error: null,
    });

    // Lazy-load: reveal once the container nears the viewport.
    useEffect(() => {
      const currentContainer = containerRef.current;
      if (!currentContainer) return;

      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              setIsVisible(true);
              observer.unobserve(entry.target);
            }
          });
        },
        { rootMargin: '50px', threshold: 0.01 },
      );

      observer.observe(currentContainer);
      return () => observer.unobserve(currentContainer);
    }, []);

    // Capture effect. `active` + the request's AbortSignal guard the async completion so a
    // stale request (props changed A→B) can never overwrite the current one.
    useEffect(() => {
      if (!isReady || !isVisible) return;

      let active = true;
      const controller = new AbortController();
      // Allow public callbacks to fire again for this (re-run) request — even when returning
      // to a previously seen key (A→B→A), so onError/onLoad aren't suppressed by a stale tag.
      firedRef.current = { load: null, error: null };
      // Atomic reset: any prior loaded/error is discarded for this request so a returning
      // key (A→B→A) can't resurrect stale state. This synchronous setState is intentional.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState({ status: 'loading', requestKey: currentKey });

      captureMap(captureOptions, { signal: controller.signal })
        .then((url) => {
          if (!active || controller.signal.aborted) return;
          setState({ status: 'loading', requestKey: currentKey, url });
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          if (isAbortError(err)) return; // normal cancel
          setState({
            status: 'error',
            requestKey: currentKey,
            error: err instanceof Error ? err : new Error('Map capture failed'),
          });
        });

      return () => {
        active = false;
        controller.abort();
      };
    }, [captureOptions, currentKey, isReady, isVisible, captureMap]);

    // Fire the public callbacks once, from committed state that matches the current key —
    // never directly from the async handler (closes the commit-before-cleanup window).
    useEffect(() => {
      if ('requestKey' in state && state.requestKey === currentKey) {
        if (state.status === 'loaded' && firedRef.current.load !== currentKey) {
          firedRef.current.load = currentKey;
          onLoadRef.current?.();
        } else if (state.status === 'error' && firedRef.current.error !== currentKey) {
          firedRef.current.error = currentKey;
          onErrorRef.current?.(state.error);
        }
      }
    }, [state, currentKey]);

    const isCurrent = 'requestKey' in state && state.requestKey === currentKey;
    const showError = isCurrent && state.status === 'error';
    const isLoaded = isCurrent && state.status === 'loaded';
    const url =
      isCurrent && (state.status === 'loading' || state.status === 'loaded')
        ? state.url
        : undefined;

    const handleImgLoad = () =>
      setState((s) =>
        s.status === 'loading' && s.url
          ? { status: 'loaded', requestKey: s.requestKey, url: s.url }
          : s,
      );
    const handleImgError = () =>
      setState((s) =>
        'requestKey' in s
          ? {
              status: 'error',
              requestKey: s.requestKey,
              error: new Error('Map image failed to decode'),
            }
          : s,
      );

    return (
      <div
        ref={containerRef}
        className={`relative overflow-hidden ${containerStyles.className}`}
        style={containerStyles.style}
      >
        {showError ? (
          <div
            className="absolute inset-0 flex items-center justify-center bg-red-50 border border-red-200"
            // The capture error is technical English (often with a tile URL): kept for
            // debugging in the DOM, not shown to users as a hover title.
            data-error={state.status === 'error' ? state.error.message : undefined}
          >
            <div className="px-2 text-center text-red-500">{t('loadFailed')}</div>
          </div>
        ) : (
          <>
            {url && (
              <img
                src={url}
                alt={altText}
                onLoad={handleImgLoad}
                onError={handleImgError}
                className="absolute inset-0 w-full h-full object-cover"
              />
            )}
            {!isLoaded && <Skeleton width="100%" height="100%" className="absolute inset-0" />}
          </>
        )}
      </div>
    );
  },
);

StaticMap.displayName = 'StaticMap';

export default StaticMap;
