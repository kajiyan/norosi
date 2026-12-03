import { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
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
}: UseMapNavigationParams) {
  const dispatch = useDispatch<AppDispatch>();
  const [isMapLoaded, setIsMapLoaded] = useState(false);
  const [hasInitialCentered, setHasInitialCentered] = useState(false);

  const gpsPosition = useSelector(selectGpsPosition);
  const shouldCenterMap = useSelector(selectShouldCenterMap);
  const lastMapViewport = useSelector(selectLastMapViewport);

  // Extended handleMapLoad to track map initialization
  const handleMapLoad = useCallback(
    (_event: MapEvent) => {
      setIsMapLoaded(true);
      handleMapLoadBase();
    },
    [handleMapLoadBase],
  );

  // Save viewport to Redux on every move end for restoration on remount
  const handleMoveEnd = useCallback(() => {
    onViewportChange();
    const map = mapRef.current?.getMap?.();
    if (map) {
      const center = map.getCenter();
      dispatch(
        setLastMapViewport({
          longitude: center.lng,
          latitude: center.lat,
          zoom: map.getZoom(),
        }),
      );
    }
  }, [onViewportChange, dispatch, mapRef]);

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
