import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { NextIntlClientProvider } from 'next-intl';
import type { MapRef } from 'react-map-gl/maplibre';
import { createTestStore } from '@/test-utils/createTestStore';
import { useMapNavigation } from '../useMapNavigation';

const at = (url: string) => window.history.replaceState(null, '', url);
const currentUrl = () => window.location.pathname + window.location.search;

/** The map's position; a pan or zoom changes it before `moveend`. */
let view = { lat: 35.6812, lng: 139.7671, zoom: 15 };
const map = {
  getCenter: () => ({ lat: view.lat, lng: view.lng }),
  getZoom: () => view.zoom,
};
const mapRef = { current: { getMap: () => map } as unknown as MapRef };

type Selection = {
  selectedTokenId: string | null;
  selectedNftTokenId: string | null;
  linkPending: boolean;
};
const NONE: Selection = { selectedTokenId: null, selectedNftTokenId: null, linkPending: false };
const NFT: Selection = { ...NONE, selectedTokenId: 'a', selectedNftTokenId: '356812000139767100' };
const SIGNAL: Selection = { ...NONE, selectedTokenId: 'sig_x' };
const PENDING: Selection = { ...NONE, linkPending: true };

function render(
  locale: 'ja' | 'en',
  urlCoordinates: { latitude: number; longitude: number; zoom: number } | null = null,
  initial: Selection = NONE,
) {
  const store = createTestStore();
  const noop = () => {};
  const hook = renderHook(
    (selection: Selection) =>
      useMapNavigation({
        mapRef,
        targetViewState: null,
        markFlyToComplete: noop,
        refetchImmediate: noop,
        onViewportChange: noop,
        handleMapLoadBase: noop,
        urlCoordinates,
        ...selection,
      }),
    {
      initialProps: initial,
      wrapper: ({ children }) => (
        <Provider store={store}>
          <NextIntlClientProvider locale={locale} messages={{}}>
            {children}
          </NextIntlClientProvider>
        </Provider>
      ),
    },
  );
  return { ...hook, store };
}

describe('useMapNavigation — the URL mirrors the map', () => {
  beforeEach(() => {
    view = { lat: 35.6812, lng: 139.7671, zoom: 15 };
  });
  afterAll(() => at('/'));

  it.each([
    ['ja', '/', ''],
    ['en', '/en', '/en'],
  ] as const)(
    '%s: position → selected NFT → (pan/zoom keeps it) → deselected → position',
    (locale, root, prefix) => {
      at(root);
      const { result, rerender } = render(locale);

      // Drag and zoom: the position, zoom included.
      view = { lat: 35.7, lng: 139.8, zoom: 14.37 };
      act(() => result.current.handleMoveEnd());
      expect(currentUrl()).toBe(`${prefix}/@35.700000,139.800000,14.37z`);

      // Selecting an NFT.
      rerender(NFT);
      expect(currentUrl()).toBe(`${root}?select=356812000139767100`);

      // Panning while selected keeps the selection URL.
      view = { lat: 35.71, lng: 139.81, zoom: 16 };
      act(() => result.current.handleMoveEnd());
      expect(currentUrl()).toBe(`${root}?select=356812000139767100`);

      // Deselecting: the position.
      rerender(NONE);
      expect(currentUrl()).toBe(`${prefix}/@35.710000,139.810000,16z`);
    },
  );

  // A plain `replaceState(null, …)` enters Next's router as an ACTION_RESTORE, which
  // discards a navigation in flight (a moveend during the AR toggle's router.push
  // cancelled it): the write keeps the entry's own state and stays out of the router.
  it("writes with the history entry's own state (Next's), never a fresh one", () => {
    window.history.replaceState({ __NA: true, marker: 1 }, '', '/');
    const { result } = render('ja');
    view = { lat: 35.7, lng: 139.8, zoom: 14 };
    act(() => result.current.handleMoveEnd());
    expect(currentUrl()).toBe('/@35.700000,139.800000,14z');
    expect(window.history.state).toEqual({ __NA: true, marker: 1 });
  });

  // The URL already is what the map opened: a pending ?select= stays until resolved.
  it('does not rewrite the URL at mount', () => {
    at('/?select=356812000139767100');
    render('ja', null, PENDING);
    expect(currentUrl()).toBe('/?select=356812000139767100');
  });

  // A link's token may load only after the fly-in: the fly-in's own moveend (or a pan)
  // rewrites the position but keeps the pending `?select=`; the selection, once made,
  // rewrites the URL to it.
  it('keeps a pending ?select= through moves until its token is selected', () => {
    at('/@35.600000,139.700000,16z?select=356812000139767100');
    const { result, rerender } = render('ja', null, PENDING);
    view = { lat: 35.6, lng: 139.7, zoom: 16 };
    act(() => result.current.handleMoveEnd());
    expect(currentUrl()).toBe('/@35.600000,139.700000,16z?select=356812000139767100');
    view = { lat: 35.65, lng: 139.75, zoom: 15 };
    act(() => result.current.handleMoveEnd());
    expect(currentUrl()).toBe('/@35.650000,139.750000,15z?select=356812000139767100');
    rerender(NFT);
    expect(currentUrl()).toBe('/?select=356812000139767100');
  });

  it('a dismissed pending ?select= (background tap) leaves the position alone', () => {
    at('/@35.600000,139.700000,16z?select=356812000139767100');
    const { rerender } = render('ja', null, PENDING);
    rerender(NONE);
    expect(currentUrl()).toBe('/@35.681200,139.767100,15z');
  });

  // A temporary signal is never in the URL: selecting one shows the position — and drops
  // a `?select=` still pending for a token that never loaded.
  it('selecting a temporary signal writes the position and drops a pending ?select=', () => {
    at('/?select=356812000139767100');
    const { result, rerender } = render('ja', null, PENDING);
    rerender(SIGNAL);
    expect(currentUrl()).toBe('/@35.681200,139.767100,15z');
    // Panning while the signal is selected follows the position.
    view = { lat: 35.7, lng: 139.8, zoom: 14 };
    act(() => result.current.handleMoveEnd());
    expect(currentUrl()).toBe('/@35.700000,139.800000,14z');
  });

  // Where this mount opens is the saved viewport from the start, so a viewport left over
  // from an earlier visit cannot stand in for it (ViewToggle, during a link's fly-in).
  it('makes the URL coordinates the saved viewport at mount; none without them', () => {
    const coords = { latitude: 34.6937, longitude: 135.5023, zoom: 16 };
    expect(render('ja', coords).store.getState().sensor.lastMapViewport).toEqual({
      latitude: 34.6937,
      longitude: 135.5023,
      zoom: 16,
    });
    expect(render('ja').store.getState().sensor.lastMapViewport).toBeNull();
  });
});
