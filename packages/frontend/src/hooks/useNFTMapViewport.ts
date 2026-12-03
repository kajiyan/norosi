import { useCallback, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import debounce from 'lodash.debounce';
import type { MapRef } from 'react-map-gl/maplibre';

// Type for debounced function returned by lodash.debounce
interface DebouncedFunction<T extends (...args: unknown[]) => unknown> {
  (...args: Parameters<T>): ReturnType<T> | undefined;
  cancel(): void;
  flush(): ReturnType<T> | undefined;
}
import {
  fetchTokensForViewport,
  loadTokensFromIndexedDB,
  updateViewport,
  selectMapViewport,
  selectMapLoading,
  selectMapError,
  selectSessionCutoffStatus,
  selectSessionCutoffEpochSec,
} from '@/lib/slices/nftMapSlice';
import {
  fetchSignalsForViewport,
  recordSignalViewportRequest,
  selectSignalFailure,
} from '@/lib/slices/signalSlice';
import { isCutoffEnabled } from '@/lib/session/cutoffConfig';
import {
  hasSignificantViewportChange,
  optimizeH3Queries,
  getSignalQueryResolution,
} from '@/utils/h3Utils';
import type { AppDispatch } from '@/lib/store';
import type { MapViewportState } from '@/types/mapTypes';
import { createLogger } from '@/utils/logger';

const log = createLogger('viewport');

interface UseNFTMapViewportOptions {
  debounceMs?: number;
  significantChangeThreshold?: number;
  enabled?: boolean;
}

interface UseNFTMapViewportResult {
  onViewportChange: () => void;
  viewport: MapViewportState | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
  refetchImmediate: () => void;
}

export function useNFTMapViewport(
  mapRef: React.RefObject<MapRef | null>,
  options: UseNFTMapViewportOptions = {},
): UseNFTMapViewportResult {
  const { debounceMs = 300, significantChangeThreshold = 0.001, enabled = true } = options;

  const dispatch = useDispatch<AppDispatch>();
  const viewport = useSelector(selectMapViewport);
  const loading = useSelector(selectMapLoading);
  const error = useSelector(selectMapError);
  const signalFailure = useSelector(selectSignalFailure);
  const signalFailureRef = useRef(signalFailure);

  // Issue #323 Phase 2: gate the NFT reads on the session cutoff (stg only). The cutoff is
  // bootstrapped app-wide in ClientLayout, so it's resolved on every route; here we only read
  // it. Read cutoff/readiness via refs so the stable fetch callback isn't re-created / doesn't
  // need them in its dep array (signals stay cutoff-independent).
  const sessionCutoffStatus = useSelector(selectSessionCutoffStatus);
  const sessionCutoffEpochSec = useSelector(selectSessionCutoffEpochSec);
  const cutoffRef = useRef(sessionCutoffEpochSec);
  const nftReadyRef = useRef(!isCutoffEnabled() || sessionCutoffStatus === 'ready');

  useEffect(() => {
    signalFailureRef.current = signalFailure;
    cutoffRef.current = sessionCutoffEpochSec;
    nftReadyRef.current = !isCutoffEnabled() || sessionCutoffStatus === 'ready';
  }, [sessionCutoffEpochSec, sessionCutoffStatus, signalFailure]);

  const previousH3CellsRef = useRef<{
    r6: string[];
    r8: string[];
    r10: string[];
    r12: string[];
  }>({ r6: [], r8: [], r10: [], r12: [] });

  const lastBoundsRef = useRef<[number, number, number, number] | null>(null);

  const fetchTokensForCurrentViewport = useCallback(() => {
    if (!enabled || !mapRef.current) {
      log.debug('❌ Early return: enabled =', enabled, 'mapRef =', !!mapRef.current);
      return;
    }

    try {
      const map = mapRef.current.getMap();
      if (!map) {
        log.debug('❌ Early return: map not available');
        return;
      }

      // Note: Removed map.loaded() check - it was too strict during navigation
      // The map can process getBounds() even while tiles are loading

      const bounds = map.getBounds();
      const zoom = map.getZoom();

      const boundsArray: [number, number, number, number] = [
        bounds.getWest(),
        bounds.getSouth(),
        bounds.getEast(),
        bounds.getNorth(),
      ];

      log.debug('Viewport evaluated', {
        zoom,
        hasPreviousBounds: lastBoundsRef.current !== null,
        threshold: significantChangeThreshold,
      });

      const hasSignificantChange = hasSignificantViewportChange(
        boundsArray,
        lastBoundsRef.current,
        significantChangeThreshold,
      );

      if (!hasSignificantChange) {
        log.debug('❌ Early return: no significant viewport change');
        return;
      }

      log.debug('✅ Significant viewport change detected');

      lastBoundsRef.current = boundsArray;

      const viewportBounds = {
        bounds: boundsArray,
        zoom,
      };

      const h3CellsResult = optimizeH3Queries(viewportBounds, previousH3CellsRef.current);

      log.debug('H3 optimization result:', {
        shouldRefetch: h3CellsResult.shouldRefetch,
        previousCells: {
          r6: previousH3CellsRef.current.r6.length,
          r8: previousH3CellsRef.current.r8.length,
          r10: previousH3CellsRef.current.r10.length,
          r12: previousH3CellsRef.current.r12.length,
        },
        newCells: {
          r6: h3CellsResult.r6.length,
          r8: h3CellsResult.r8.length,
          r10: h3CellsResult.r10.length,
          r12: h3CellsResult.r12.length,
        },
      });

      if (!h3CellsResult.shouldRefetch) {
        log.debug('❌ Skipping fetch - sufficient overlap with previous query');
        return;
      }

      log.debug('✅ Dispatching fetchTokensForViewport');

      previousH3CellsRef.current = {
        r6: h3CellsResult.r6,
        r8: h3CellsResult.r8,
        r10: h3CellsResult.r10,
        r12: h3CellsResult.r12,
      };

      const mapViewport = {
        bounds: boundsArray,
        zoom,
        center: [(boundsArray[0] + boundsArray[2]) / 2, (boundsArray[1] + boundsArray[3]) / 2] as [
          number,
          number,
        ],
      };

      dispatch(updateViewport(mapViewport));

      // Issue #323 Phase 2: gate ONLY the NFT reads (IndexedDB + network) on the cutoff being
      // ready (stg). Signals below stay unconditional — they are cutoff-independent (Phase 1).
      // When the cutoff later becomes ready, a ready-transition effect forces a fresh NFT fetch
      // for the current viewport (so the gated-off initial fetch runs with the right sinceTime).
      if (nftReadyRef.current) {
        const sinceTime = isCutoffEnabled() ? String(cutoffRef.current) : '0';

        // Offline-first loading: Load from IndexedDB first for instant display
        dispatch(
          loadTokensFromIndexedDB({
            h3Cells: {
              r6: h3CellsResult.r6,
              r8: h3CellsResult.r8,
              r10: h3CellsResult.r10,
              r12: h3CellsResult.r12,
            },
          }),
        );

        // Then fetch from network to update with latest data
        dispatch(
          fetchTokensForViewport({
            h3Cells: {
              r6: h3CellsResult.r6,
              r8: h3CellsResult.r8,
              r10: h3CellsResult.r10,
              r12: h3CellsResult.r12,
            },
            viewport: mapViewport,
            sinceTime,
          }),
        );
      }

      // Fetch ephemeral signals in parallel.
      // Use the fine r8 cells only when they fully cover the viewport (r8 set not
      // truncated at the cap); otherwise coarse r6 spans the visible area. Preferring
      // r8 as soon as it fits keeps the query close to the view and limits r6's
      // over-fetch crowding out in-viewport signals at high density (Codex PR #205).
      // The centre cell always survives truncation (getH3CellsForBounds), so a centred
      // signal shows at every zoom. See getSignalQueryResolution.
      const signalResolution = getSignalQueryResolution(h3CellsResult.r8.length);
      const signalCells = signalResolution === 'r8' ? h3CellsResult.r8 : h3CellsResult.r6;
      if (signalCells.length > 0) {
        const signalRequest = {
          h3Cells: signalCells,
          resolution: signalResolution as 'r6' | 'r8',
        };
        // Always remember the newest viewport intent. A 429/503 gate suppresses
        // only signals I/O; NFT reads and viewport state continue normally.
        dispatch(recordSignalViewportRequest(signalRequest));
        if (!signalFailureRef.current?.requiresManualRetry) {
          dispatch(fetchSignalsForViewport(signalRequest));
        }
      }
    } catch {
      log.error('Viewport fetch failed');
    }
  }, [enabled, mapRef, dispatch, significantChangeThreshold]);

  // Use ref to maintain stable debounced function reference
  const debouncedFetchRef = useRef<DebouncedFunction<typeof fetchTokensForCurrentViewport> | null>(
    null,
  );

  useEffect(() => {
    // A fetch that comes due while the camera still moves is skipped: the move that stopped
    // the one whose moveend scheduled it (a second locate press, a drag, a mint dialog's
    // centring) would have it read a passing viewport — bowed out mid-flight — and its late
    // answer could overwrite the destination's (fetchTokensForViewport keeps no request id).
    // Every move ends with a moveend of its own, which schedules the fetch for where it stops.
    debouncedFetchRef.current = debounce(() => {
      if (mapRef.current?.getMap()?.isMoving()) return;
      fetchTokensForCurrentViewport();
    }, debounceMs);
    return () => debouncedFetchRef.current?.cancel();
  }, [fetchTokensForCurrentViewport, debounceMs, mapRef]);

  const debouncedFetch = useCallback(() => {
    debouncedFetchRef.current?.();
  }, []);

  const onViewportChange = useCallback(() => {
    if (!enabled) return;
    debouncedFetch();
  }, [enabled, debouncedFetch]);

  const refetch = useCallback(() => {
    lastBoundsRef.current = null;
    previousH3CellsRef.current = { r6: [], r8: [], r10: [], r12: [] };
    fetchTokensForCurrentViewport();
  }, [fetchTokensForCurrentViewport]);

  const refetchImmediate = useCallback(() => {
    log.debug('refetchImmediate called: canceling debounced fetch and fetching immediately');
    debouncedFetchRef.current?.cancel(); // Cancel any pending debounced fetch
    lastBoundsRef.current = null;
    previousH3CellsRef.current = { r6: [], r8: [], r10: [], r12: [] };
    fetchTokensForCurrentViewport();
  }, [fetchTokensForCurrentViewport]);

  // Issue #323 Phase 2: when the cutoff first becomes 'ready', force one NFT fetch for the
  // current viewport (resetting the skip refs) so the earlier NFT-gated-off fetch runs now
  // with the correct sinceTime. Only fires on the idle/loading→ready edge, never on prod.
  const prevCutoffReadyRef = useRef(false);
  useEffect(() => {
    if (!isCutoffEnabled()) return;
    const ready = sessionCutoffStatus === 'ready';
    if (ready && !prevCutoffReadyRef.current && enabled) {
      refetchImmediate();
    }
    prevCutoffReadyRef.current = ready;
  }, [sessionCutoffStatus, enabled, refetchImmediate]);

  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map || !enabled) return;

    const handleLoad = () => {
      setTimeout(() => {
        fetchTokensForCurrentViewport();
      }, 100);
    };

    const handleMoveEnd = () => {
      onViewportChange();
    };

    const handleZoomEnd = () => {
      onViewportChange();
    };

    if (map.loaded()) {
      handleLoad();
    } else {
      map.once('load', handleLoad);
    }

    map.on('moveend', handleMoveEnd);
    map.on('zoomend', handleZoomEnd);

    return () => {
      if (map) {
        map.off('load', handleLoad);
        map.off('moveend', handleMoveEnd);
        map.off('zoomend', handleZoomEnd);
      }
      debouncedFetchRef.current?.cancel();
    };
  }, [mapRef, enabled, onViewportChange, fetchTokensForCurrentViewport]);

  return {
    onViewportChange,
    viewport,
    loading,
    error,
    refetch,
    refetchImmediate,
  };
}
