import { useCallback, useState } from 'react';
import type { MapRef } from 'react-map-gl/maplibre';
import type { MapErrorEvent, MapMoveEvent, MapStateHook } from '@/types/mapTypes';
import { MAP_CONFIG, MAP_ERROR_MESSAGES } from '@/config/mapConstants';

export function useMapState(
  mapRef: React.RefObject<MapRef | null>,
  onViewportChange: () => void,
): MapStateHook {
  const [currentZoom, setCurrentZoom] = useState<number>(MAP_CONFIG.STYLES.DEFAULT_ZOOM);
  const [currentBounds, setCurrentBounds] = useState<[number, number, number, number] | null>(null);
  const [mapError, setMapError] = useState<Error | null>(null);

  // Zoom and bounds come from move events; read them from the map itself too, so a map
  // that opens right at its position (a `/@…` URL, a restored viewport) without moving
  // starts with them (layer visibility, viewport filtering).
  const syncFromMap = useCallback(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;
    setCurrentZoom(map.getZoom());
    const bounds = map.getBounds();
    setCurrentBounds([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]);
  }, [mapRef]);

  const handleMapLoad = useCallback(() => {
    setMapError(null);
    syncFromMap();
    onViewportChange();
  }, [onViewportChange, syncFromMap]);

  const handleMapError = useCallback((error: MapErrorEvent) => {
    console.error('Map error:', error);
    setMapError(new Error(MAP_ERROR_MESSAGES.LOAD_FAILED));
  }, []);

  const handleMove = useCallback(
    (evt: MapMoveEvent) => {
      setCurrentZoom(evt.viewState.zoom);
      const bounds = mapRef.current?.getMap()?.getBounds();
      if (bounds) {
        setCurrentBounds([
          bounds.getWest(),
          bounds.getSouth(),
          bounds.getEast(),
          bounds.getNorth(),
        ]);
      }
    },
    [mapRef],
  );

  return {
    currentZoom,
    currentBounds,
    mapError,
    handlers: {
      handleMapLoad,
      handleMapError,
      handleMove,
    },
  };
}
