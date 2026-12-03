'use client';

import React, { useCallback, useRef, useMemo, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { AppDispatch } from '@/lib/store';
import Map, { Marker, type MapRef, type MapLayerMouseEvent } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useNFTMapViewport } from '@/hooks/useNFTMapViewport';
import { useMapState } from '@/hooks/useMapState';
import { MAP_CONFIG } from '@/config/mapConstants';
import { useInitialViewState } from '@/hooks/useInitialViewState';
import {
  selectSessionVisibleTokens,
  selectMapLoading,
  selectMapError,
} from '@/lib/slices/nftMapSlice';
import { selectCacheStats, updateTokenAccess } from '@/lib/slices/nftMapCacheSlice';
import {
  processTokenData,
  signalToProcessedToken,
  filterTokensInViewport,
  limitTokensByPriority,
} from '@/utils/mapDataTransform';
import { selectVisibleSignals } from '@/lib/slices/signalSlice';
import { DeckGLOverlay } from './DeckGLOverlay';
import MapErrorBoundary from './MapErrorBoundary';
import MapControls from './MapControls';
import NFTMarkers from './NFTMarkers';
import { useExperimentCondition } from '@/lib/experiment/useExperimentCondition';
import MapError from './MapError';
import { NFTDetailPanel } from './NFTDetailPanel';
import { useMapLocationSync } from '@/hooks/useMapLocationSync';
import {
  selectGpsPosition,
  fetchCurrentLocation,
  selectIsFetchingLocation,
  selectLastMapViewport,
  type GpsErrorKind,
} from '@/lib/slices/sensorSlice';
import { useToast } from '@/components/ui/Toast';
import { detectLocationPlatform, getPermissionToastHint } from '@/utils/locationGuidance';
import { selectWeatherColorIndex } from '@/lib/slices/weatherSlice';
import { CircleButton } from '@/components/ui/CircleButton';
import { GpsIcon, GpsFilledIcon } from '@/components/ui/Icons';
import type { URLCoordinates } from '@/hooks/useURLCoordinates';
import { useMapNavigation } from '@/hooks/useMapNavigation';
import { useMapTokenSelection } from '@/hooks/useMapTokenSelection';
import { useMapLayers } from '@/hooks/useMapLayers';
import { MAP_MARKER_Z_INDEX } from '@/config/mapMarkerZIndex';

interface MapComponentProps {
  urlCoordinates?: URLCoordinates | null;
  /** Whether URL coordinates are expected (prevents hotspot flyTo during hydration) */
  expectingUrlCoordinates?: boolean;
}

/**
 * Toast copy for GPS button failures, keyed by structured error kind. The
 * compass-only flow never opens the mint modal, so permission failures must
 * carry a concrete settings destination here too (platform-aware hint).
 */
function gpsToastMessage(kind: GpsErrorKind | undefined): string {
  switch (kind) {
    case 'permission-denied':
      return "Location access is blocked. Enable it in your browser's site settings, then tap the GPS button again.";
    case 'permission-retryable':
      return "Location access wasn't granted. Tap the GPS button and choose Allow if the prompt appears. If none appears, enable location in your browser's site settings.";
    case 'permission-ambiguous':
      return `Location access wasn't granted. Tap the GPS button to retry. ${getPermissionToastHint(detectLocationPlatform())}`;
    case 'unsupported':
      return "Your browser doesn't support location.";
    default:
      return "Couldn't get your location. Tap the GPS button to retry.";
  }
}

const MapComponent = React.memo(function MapComponent({
  urlCoordinates,
  expectingUrlCoordinates = false,
}: MapComponentProps) {
  const mapRef = useRef<MapRef | null>(null);
  const dispatch = useDispatch<AppDispatch>();
  const { addToast } = useToast();

  // Redux selectors
  const visibleTokens = useSelector(selectSessionVisibleTokens);
  const visibleSignals = useSelector(selectVisibleSignals);
  const nftMapLoading = useSelector(selectMapLoading);
  const nftMapError = useSelector(selectMapError);
  const gpsPosition = useSelector(selectGpsPosition);
  const cacheStats = useSelector(selectCacheStats);
  const isFetchingLocation = useSelector(selectIsFetchingLocation);
  const weatherColorIndex = useSelector(selectWeatherColorIndex);
  const lastMapViewport = useSelector(selectLastMapViewport);

  // Dynamic initial view state based on hotspots or URL coordinates
  const { initialViewState, targetViewState, markFlyToComplete } = useInitialViewState({
    urlCoordinates,
    expectingUrlCoordinates,
    restoredViewport: lastMapViewport,
  });

  // NFT map viewport hook
  const { onViewportChange, refetchImmediate } = useNFTMapViewport(mapRef, {
    enabled: true,
    debounceMs: MAP_CONFIG.PERFORMANCE.DEBOUNCE_MS,
  });

  // Sync map center with GPS when available
  useMapLocationSync(mapRef, {
    enabled: !!gpsPosition,
    fly: true,
    minAccuracy: 100,
    onSyncComplete: refetchImmediate,
  });

  // Map state management hook
  const { currentZoom, currentBounds, mapError, handlers } = useMapState(mapRef, onViewportChange);

  // --- Extracted hooks ---

  // Map navigation: fly-to, GPS auto-center, viewport persistence
  const { handleMapLoad, handleMoveEnd } = useMapNavigation({
    mapRef,
    targetViewState,
    markFlyToComplete,
    refetchImmediate,
    onViewportChange,
    handleMapLoadBase: handlers.handleMapLoad,
    urlCoordinates,
    expectingUrlCoordinates,
  });

  // Process token data + merge ephemeral signals
  const processedTokens = useMemo(() => {
    const nftTokens = processTokenData(visibleTokens);
    const signalTokens = visibleSignals.map(signalToProcessedToken);
    return [...nftTokens, ...signalTokens];
  }, [visibleTokens, visibleSignals]);

  // Experiment #169: reference visualization (connection lines, tree highlight/dimming)
  // is C-only; gated to the staging host. Defaults to full app (C) until resolved.
  const { showReferenceVisualization, referencesFetchEnabled } = useExperimentCondition();

  // Token/tree selection, auto-select from URL, dimming
  const {
    selectedTokenId,
    selectedTreeId,
    selectedTreeTokenIds,
    selectedToken,
    dimmedTokenIds,
    handleTokenClick,
    handleDetailPanelClose,
    handleMapBackgroundClick,
  } = useMapTokenSelection({ processedTokens, urlCoordinates, referencesFetchEnabled });

  // Deck.gl layers: connection lines, observer circle, smoke reach
  const { deckLayers, isNight, observerCircleColor } = useMapLayers({
    processedTokens,
    currentZoom,
    selectedTreeId,
    selectedTreeTokenIds,
    selectedToken,
    gpsPosition,
    weatherColorIndex,
    showReferenceVisualization,
  });

  // Filter tokens in viewport
  const visibleProcessedTokens = useMemo(() => {
    if (!currentBounds) return processedTokens;
    return filterTokensInViewport(processedTokens, currentBounds);
  }, [processedTokens, currentBounds]);

  // Limit markers by priority
  const tokensToShow = useMemo(() => {
    return limitTokensByPriority(
      visibleProcessedTokens,
      MAP_CONFIG.PERFORMANCE.MAX_VISIBLE_MARKERS,
    );
  }, [visibleProcessedTokens]);

  // Track visible tokens for access timestamp updates
  useEffect(() => {
    if (tokensToShow.length > 0) {
      const visibleIds = tokensToShow.map((t) => t.id);
      dispatch(updateTokenAccess(visibleIds));
    }
  }, [tokensToShow, dispatch]);

  // Log cache stats (development only)
  useEffect(() => {
    if (process.env.NODE_ENV === 'development') {
      console.log('[MapComponent] Cache stats:', cacheStats);
    }
  }, [cacheStats]);

  // Handle GPS location button click. On failure the button doubles as Retry;
  // the toast explains why (iOS OS-level denial has no native prompt at all).
  const handleLocationClick = useCallback(async () => {
    const result = await dispatch(fetchCurrentLocation());
    // condition-aborted dispatch (a fetch is already in flight) stays silent —
    // the button is already showing its loading spinner
    if (fetchCurrentLocation.rejected.match(result) && !result.meta.condition) {
      addToast({ type: 'error', message: gpsToastMessage(result.payload?.kind) });
    }
  }, [dispatch, addToast]);

  // Drag detection: track mousedown position to distinguish clicks from drags
  const mouseDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const handleMouseDown = useCallback((e: MapLayerMouseEvent) => {
    mouseDownPosRef.current = { x: e.point.x, y: e.point.y };
  }, []);

  // Handle map background click - uses drag detection
  const handleMapClick = useCallback(
    (e: MapLayerMouseEvent) => {
      if (mouseDownPosRef.current) {
        const dx = e.point.x - mouseDownPosRef.current.x;
        const dy = e.point.y - mouseDownPosRef.current.y;
        if (dx * dx + dy * dy > 9) return;
      }
      handleMapBackgroundClick();
    },
    [handleMapBackgroundClick],
  );

  if (mapError) {
    return <MapError error={mapError.message} />;
  }

  return (
    <div className="w-full h-full overflow-hidden relative">
      <MapControls nftMapLoading={nftMapLoading} nftMapError={nftMapError} isNight={isNight} />

      {/* GPS Location Button - hidden when detail panel is open */}
      {!selectedTokenId && (
        <div className="absolute bottom-[14px] right-[max(env(safe-area-inset-right,0px),1rem)] z-10">
          <CircleButton
            icon={gpsPosition ? <GpsFilledIcon /> : <GpsIcon />}
            aria-label="Get current GPS location"
            size="sm"
            isLoading={isFetchingLocation}
            onClick={handleLocationClick}
            variant="white"
          />
        </div>
      )}

      {/* Detail Panel for both NFTs and ephemeral signals */}
      <NFTDetailPanel
        token={selectedToken}
        onClose={handleDetailPanelClose}
        isSignal={selectedToken?.id.startsWith('sig_') ?? false}
      />

      <MapErrorBoundary
        component="map"
        resetKeys={[isNight ? MAP_CONFIG.STYLES.DARK : MAP_CONFIG.STYLES.POSITRON]}
      >
        <Map
          ref={mapRef}
          mapStyle={isNight ? MAP_CONFIG.STYLES.DARK : MAP_CONFIG.STYLES.POSITRON}
          initialViewState={initialViewState}
          dragRotate={false}
          attributionControl={false}
          onLoad={handleMapLoad}
          onError={handlers.handleMapError}
          onMove={handlers.handleMove}
          onMoveEnd={handleMoveEnd}
          onMouseDown={handleMouseDown}
          onClick={handleMapClick}
          // `isolation: isolate` forces .maplibregl-map to form a new stacking
          // context. Without it the bundled maplibre-gl CSS only sets
          // `position: relative` (no z-index), so high marker z-index values
          // like MAP_MARKER_Z_INDEX.USER_LOCATION would escape and paint above
          // sibling overlays (NFTDetailPanel z-20, MapControls z-50, etc.).
          style={{ width: '100%', height: '100%', isolation: 'isolate' }}
        >
          {/* User Location Marker */}
          {gpsPosition && (
            <Marker
              longitude={gpsPosition.longitude}
              latitude={gpsPosition.latitude}
              anchor="center"
              style={{ zIndex: MAP_MARKER_Z_INDEX.USER_LOCATION, pointerEvents: 'none' }}
            >
              <div
                className="relative flex items-center justify-center pointer-events-none"
                style={{ width: '56px', height: '56px' }}
              >
                {/* Pulsing sonar ring */}
                <div
                  className="absolute rounded-full animate-ping"
                  style={{
                    width: '52px',
                    height: '52px',
                    border: `3px solid ${observerCircleColor}`,
                    opacity: 0.5,
                  }}
                ></div>
                {/* Outer colored ring */}
                <div
                  className="relative rounded-full flex items-center justify-center"
                  style={{
                    width: '24px',
                    height: '24px',
                    backgroundColor: observerCircleColor,
                    boxShadow: `0 0 8px 2px ${observerCircleColor}`,
                  }}
                >
                  {/* White inner dot */}
                  <div
                    className="absolute rounded-full"
                    style={{ width: '10px', height: '10px', backgroundColor: '#fff' }}
                  ></div>
                  {/* Eye icon overlaid on white dot */}
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="20"
                    height="20"
                    fill="none"
                    viewBox="0 0 24 24"
                    className="absolute"
                  >
                    <path
                      fill="#1c1917"
                      d="M15.852 7c-1.3 0-2.644.53-3.687 1.572a6 6 0 0 0-.29.316 4 4 0 0 0-.522-.64C10.518 7.415 9.405 7 8.258 7c-1.299 0-2.644.53-3.687 1.572-1.96 1.961-2.107 4.998-.323 6.781.837.838 1.948 1.25 3.094 1.25 1.3 0 2.644-.53 3.687-1.573q.153-.154.291-.315.225.34.521.638c.838.838 1.948 1.25 3.095 1.25 1.299 0 2.644-.53 3.687-1.573 1.96-1.96 2.107-4.997.323-6.781C18.111 7.414 16.999 7 15.852 7m-5.263 4.476c-.037.781-.385 1.54-.98 2.134-.625.625-1.45.983-2.267.983-.463 0-1.13-.115-1.676-.66a2.28 2.28 0 0 1-.639-1.324c.926.64 2.267.49 3.168-.411.9-.901 1.049-2.242.412-3.168.415.054.904.218 1.324.637.458.458.69 1.1.658 1.809m7.593 0c-.037.781-.385 1.54-.98 2.134-.625.625-1.45.983-2.266.983-.464 0-1.13-.115-1.676-.66a2.28 2.28 0 0 1-.64-1.324c.926.64 2.268.49 3.168-.411s1.049-2.242.412-3.168c.416.054.905.218 1.324.637.458.458.69 1.1.658 1.809"
                    />
                    <path
                      fill="#fff"
                      d="M18.182 11.476c-.037.781-.385 1.54-.98 2.134-.625.625-1.45.983-2.266.983-.464 0-1.13-.115-1.676-.66a2.28 2.28 0 0 1-.64-1.324c.926.64 2.268.49 3.168-.411s1.049-2.242.412-3.168c.416.054.905.218 1.324.637.458.458.69 1.1.658 1.809M10.589 11.476c-.037.781-.385 1.54-.98 2.134-.625.625-1.45.983-2.267.983-.463 0-1.13-.115-1.676-.66a2.28 2.28 0 0 1-.639-1.324c.926.64 2.267.49 3.168-.411.9-.901 1.049-2.242.412-3.168.415.054.904.218 1.324.637.458.458.69 1.1.658 1.809"
                    />
                  </svg>
                </div>
              </div>
            </Marker>
          )}

          <NFTMarkers
            tokens={tokensToShow}
            currentZoom={currentZoom}
            onTokenClick={handleTokenClick}
            dimmedTokenIds={dimmedTokenIds}
            isNight={isNight}
            showReferenceVisualization={showReferenceVisualization}
          />

          {/* deck.gl overlay for visibility range and connection lines */}
          <DeckGLOverlay layers={deckLayers} />
        </Map>
      </MapErrorBoundary>
    </div>
  );
});

export default MapComponent;
