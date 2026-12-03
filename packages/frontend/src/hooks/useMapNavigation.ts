import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocale } from 'next-intl';
import type { MapRef, MapEvent } from 'react-map-gl/maplibre';
import type { AppDispatch } from '@/lib/store';
import { MAP_CONFIG } from '@/config/mapConstants';
import {
  selectGpsPosition,
  selectShouldCenterMap,
  clearMapCenterRequest,
  selectLastMapViewport,
  setLastMapViewport,
} from '@/lib/slices/sensorSlice';
import type { URLCoordinates } from '@/hooks/useURLCoordinates';
import { buildCoordinateUrl, SELECT_TOKEN_PARAM } from '@/lib/coordinateUrl';
import { getPathname } from '@/i18n/navigation';

interface UseMapNavigationParams {
  mapRef: React.RefObject<MapRef | null>;
  /** Target view state for initial fly-to animation */
  targetViewState: { longitude: number; latitude: number; zoom: number } | null;
  markFlyToComplete: () => void;
  refetchImmediate: () => void;
  onViewportChange: () => void;
  /** Base map load handler from useMapState */
  handleMapLoadBase: () => void;
  urlCoordinates?: URLCoordinates | null;
  expectingUrlCoordinates?: boolean;
  /** A link's `?select=` still waiting for its token (useMapTokenSelection): the URL
   *  keeps it while the position is rewritten */
  linkPending?: boolean;
  /** The selected marker (useMapTokenSelection): any change rewrites the URL */
  selectedTokenId?: string | null;
  /** The selected NFT's tokenId (useMapTokenSelection): the URL becomes `/?select=<it>`;
   *  null while nothing or a temporary signal is selected (the URL shows the position) */
  selectedNftTokenId?: string | null;
}

/**
 * Handles map navigation: fly-to animations, GPS auto-centering,
 * Redux center requests, and viewport persistence.
 */
export function useMapNavigation({
  mapRef,
  targetViewState,
  markFlyToComplete,
  refetchImmediate,
  onViewportChange,
  handleMapLoadBase,
  urlCoordinates,
  expectingUrlCoordinates = false,
  linkPending = false,
  selectedTokenId = null,
  selectedNftTokenId = null,
}: UseMapNavigationParams) {
  const dispatch = useDispatch<AppDispatch>();
  const locale = useLocale();
  const [isMapLoaded, setIsMapLoaded] = useState(false);
  const [hasInitialCentered, setHasInitialCentered] = useState(false);

  const gpsPosition = useSelector(selectGpsPosition);
  const shouldCenterMap = useSelector(selectShouldCenterMap);
  const lastMapViewport = useSelector(selectLastMapViewport);

  // The URL's position is where this mount opens (or flies in to): make it the saved
  // viewport right away, so one left over from an earlier visit never stands in for it
  // (ViewToggle reads it while an NFT is selected and the URL has no position). GPS
  // auto-centering already skips a map opened by URL coordinates.
  const mountCoordinates = useRef(urlCoordinates);
  useEffect(() => {
    const c = mountCoordinates.current;
    if (c)
      dispatch(setLastMapViewport({ longitude: c.longitude, latitude: c.latitude, zoom: c.zoom }));
  }, [dispatch]);

  // Extended handleMapLoad to track map initialization
  const handleMapLoad = useCallback(
    (_event: MapEvent) => {
      setIsMapLoaded(true);
      handleMapLoadBase();
    },
    [handleMapLoadBase],
  );

  // The URL mirrors the map the way Google Maps does: the selected NFT
  // (`/?select=<tokenId>`, a temporary signal excepted) or else the position
  // (`/@lat,lng,zoomz`, keeping a link's `?select=` that is still waiting for its token).
  // replaceState with the CURRENT history state (Next's own `__NA` entry): no history
  // entry per pan or selection, and the write stays out of Next's router. A plain
  // `replaceState(null, …)` is routed in as an ACTION_RESTORE, which discards a navigation
  // in flight (app-router-instance.js dispatchAction): a `moveend` — the end of a fly-in,
  // an inertia pan, a `resize()` — during the AR toggle's or a Bar link's router.push
  // silently cancelled it. The cost: Next's usePathname / canonicalUrl stay at the mount
  // URL, so the position is read from window.location or lastMapViewport (ViewToggle),
  // the map page reads its coords once at mount, and a dev-only HMR refresh may snap the
  // URL back to the mount URL.
  const selectedRef = useRef(selectedNftTokenId);
  const linkPendingRef = useRef(linkPending);
  const writeUrl = useCallback(() => {
    const map = mapRef.current?.getMap?.();
    const tokenId = selectedRef.current;
    if (!tokenId && !map) return;
    const url = new URL(window.location.href);
    if (tokenId) {
      url.pathname = getPathname({ href: '/', locale });
      url.searchParams.set(SELECT_TOKEN_PARAM, tokenId);
    } else {
      const center = map!.getCenter();
      url.pathname = getPathname({
        href: buildCoordinateUrl(center.lat, center.lng, map!.getZoom()),
        locale,
      });
      if (!linkPendingRef.current) url.searchParams.delete(SELECT_TOKEN_PARAM);
    }
    const next = url.pathname + url.search + url.hash;
    if (next !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [mapRef, locale]);

  // A change of selection, or a link's pending `?select=` ending (resolved into a
  // selection, or dismissed), rewrites the URL: the NFT, or the position (without a
  // `?select=` once nothing is pending). Not at mount: the URL already is what the map
  // opened.
  const lastSelection = useRef(selectedTokenId);
  const lastPending = useRef(linkPending);
  useEffect(() => {
    selectedRef.current = selectedNftTokenId;
    linkPendingRef.current = linkPending;
    if (lastSelection.current === selectedTokenId && lastPending.current === linkPending) return;
    lastSelection.current = selectedTokenId;
    lastPending.current = linkPending;
    writeUrl();
  }, [selectedTokenId, selectedNftTokenId, linkPending, writeUrl]);

  // Save viewport to Redux on every move end for restoration on remount. While an NFT
  // is selected the URL stays `/?select=`; otherwise it follows the position (a link's
  // pending `?select=` rides along until its token loads or the user dismisses it).
  const handleMoveEnd = useCallback(() => {
    onViewportChange();
    const map = mapRef.current?.getMap?.();
    if (map) {
      const center = map.getCenter();
      dispatch(
        setLastMapViewport({ longitude: center.lng, latitude: center.lat, zoom: map.getZoom() }),
      );
      if (!selectedRef.current) writeUrl();
    }
  }, [onViewportChange, dispatch, mapRef, writeUrl]);

  // Fly to hotspot after map loads (first visit only)
  useEffect(() => {
    if (!isMapLoaded || !targetViewState) {
      return undefined;
    }

    const map = mapRef.current?.getMap?.();
    if (!map) {
      return undefined;
    }

    let handleFlyToEnd: (() => void) | null = null;

    const timeoutId = setTimeout(() => {
      handleFlyToEnd = () => {
        markFlyToComplete();
        refetchImmediate();
      };
      map.once('moveend', handleFlyToEnd);
      map.flyTo({
        center: [targetViewState.longitude, targetViewState.latitude],
        zoom: targetViewState.zoom,
        speed: 1.2,
        curve: 1.42,
        essential: true,
      });
    }, 500);

    return () => {
      clearTimeout(timeoutId);
      if (handleFlyToEnd) {
        map.off('moveend', handleFlyToEnd);
      }
    };
  }, [isMapLoaded, targetViewState, markFlyToComplete, refetchImmediate, mapRef]);

  // Auto-center map on first GPS acquisition after map loads
  useEffect(() => {
    if (
      !hasInitialCentered &&
      isMapLoaded &&
      gpsPosition &&
      !urlCoordinates &&
      !expectingUrlCoordinates &&
      !lastMapViewport
    ) {
      setHasInitialCentered(true);
      if (gpsPosition.source === 'manual') {
        return;
      }
      const map = mapRef.current?.getMap?.();
      if (map) {
        map.flyTo({
          center: [gpsPosition.longitude, gpsPosition.latitude],
          zoom: MAP_CONFIG.STYLES.DEFAULT_ZOOM,
          speed: 1.2,
          curve: 1.2,
          essential: true,
        });
      }
    }
  }, [
    hasInitialCentered,
    isMapLoaded,
    gpsPosition,
    urlCoordinates,
    expectingUrlCoordinates,
    lastMapViewport,
    mapRef,
  ]);

  // Respond to map center requests from Redux (triggered by dialog open)
  useEffect(() => {
    if (shouldCenterMap && isMapLoaded && gpsPosition) {
      const map = mapRef.current?.getMap?.();
      if (map) {
        map.flyTo({
          center: [gpsPosition.longitude, gpsPosition.latitude],
          zoom: MAP_CONFIG.STYLES.DEFAULT_ZOOM,
          speed: 1.2,
          curve: 1.2,
          essential: true,
        });
        dispatch(clearMapCenterRequest());
      }
    }
  }, [shouldCenterMap, isMapLoaded, gpsPosition, dispatch, mapRef]);

  return {
    isMapLoaded,
    handleMapLoad,
    handleMoveEnd,
  };
}
