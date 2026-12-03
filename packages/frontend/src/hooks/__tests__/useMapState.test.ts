import { act, renderHook } from '@testing-library/react';
import type { MapRef } from 'react-map-gl/maplibre';
import { useMapState } from '../useMapState';

// A map that opens right at a `/@…` URL (or a restored viewport) fires no move event, so
// zoom and bounds must come from the map itself on load.
it('starts with the zoom and bounds of the loaded map, before any move', () => {
  const map = {
    getZoom: () => 20.5,
    getBounds: () => ({ getWest: () => 1, getSouth: () => 2, getEast: () => 3, getNorth: () => 4 }),
  };
  const mapRef = { current: { getMap: () => map } as unknown as MapRef };
  const { result } = renderHook(() => useMapState(mapRef, () => {}));

  act(() => result.current.handlers.handleMapLoad());

  expect(result.current.currentZoom).toBe(20.5);
  expect(result.current.currentBounds).toEqual([1, 2, 3, 4]);
});
