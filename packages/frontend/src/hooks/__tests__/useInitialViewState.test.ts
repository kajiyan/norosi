import { renderHook } from '@testing-library/react';
import { JAPAN_OVERVIEW_VIEW_STATE } from '@/config/mapConstants';
import { useInitialViewState } from '../useInitialViewState';

jest.mock('../useTopHotspots', () => ({
  useTopHotspots: () => ({ hotspots: [], loading: false, error: null }),
}));

const urlCoordinates = { latitude: 35.6812, longitude: 139.7671, zoom: 16 };

describe('useInitialViewState — URL coordinates', () => {
  // The map's own URL (reload, AR → Map, Back, a shared view): like Google Maps.
  it('opens right at them, with nothing to fly to', () => {
    const { result } = renderHook(() =>
      useInitialViewState({ urlCoordinates, persistInSession: false }),
    );
    expect(result.current.initialViewState).toEqual(urlCoordinates);
    expect(result.current.targetViewState).toBeNull();
  });

  // A link to a token (item / collection page): the fly-in from Japan, as before.
  it('flies in to them from the Japan overview for a token link', () => {
    const { result } = renderHook(() =>
      useInitialViewState({ urlCoordinates, persistInSession: false, flyIn: true }),
    );
    expect(result.current.initialViewState).toEqual(JAPAN_OVERVIEW_VIEW_STATE);
    expect(result.current.targetViewState).toEqual(urlCoordinates);
  });
});
