/**
 * deck.gl draws interleaved layers that have no beforeId at the very top of the MapLibre
 * stack, over the sight line. DeckGLOverlay keeps an invisible anchor layer in the style and
 * places every deck layer before it, so the map's own overlay layers stay on top.
 */
import { useEffect, useMemo } from 'react';
import { render } from '@testing-library/react';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { DeckGLOverlay, DECK_LAYERS_ANCHOR_ID } from '../DeckGLOverlay';

interface FakeMap {
  loaded: boolean;
  layers: string[];
  on: jest.Mock;
  off: jest.Mock;
  getLayer: jest.Mock;
  addLayer: jest.Mock;
  addControl: jest.Mock;
  removeControl: jest.Mock;
  styledata: () => void;
}

/** A style with layer ids in stack order; addLayer throws until the style has loaded. */
function fakeMap(loaded: boolean): FakeMap {
  const handlers: Array<() => void> = [];
  const map: FakeMap = {
    loaded,
    layers: [] as string[],
    on: jest.fn((event: string, fn: () => void) => event === 'styledata' && handlers.push(fn)),
    off: jest.fn((event: string, fn: () => void) => {
      const i = handlers.indexOf(fn);
      if (event === 'styledata' && i >= 0) handlers.splice(i, 1);
    }),
    getLayer: jest.fn((id: string) => (map.layers.includes(id) ? { id } : undefined)),
    addLayer: jest.fn((layer: { id: string }) => {
      if (!map.loaded) throw new Error('Style is not done loading.');
      map.layers.push(layer.id);
    }),
    addControl: jest.fn(),
    removeControl: jest.fn(),
    styledata: () => handlers.forEach((fn) => fn()),
  };
  return map;
}

let map: FakeMap;
jest.mock('react-map-gl/maplibre', () => {
  const mapRef = { getMap: () => map };
  return {
    useMap: () => ({ current: mapRef }),
    // Like react-map-gl: the control is created during render and added (with deck.gl's own
    // styledata handler) in an effect.
    useControl: (onCreate: () => unknown) => {
      const ctrl = useMemo(() => onCreate(), []); // eslint-disable-line react-hooks/exhaustive-deps
      useEffect(() => {
        map.addControl(ctrl);
        return () => map.removeControl(ctrl);
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return ctrl;
    },
  };
});

const deckLayer = (id: string) => ({
  id,
  props: { id },
  clone(props: Record<string, unknown>) {
    return { ...this, props: { ...this.props, ...props } };
  },
});

beforeEach(() => {
  jest.clearAllMocks();
});

it('places every deck layer before the anchor, which it adds once the style has loaded', () => {
  map = fakeMap(true);
  render(<DeckGLOverlay layers={[deckLayer('nft-connections'), deckLayer('smoke-reach')]} />);

  expect(map.layers).toEqual([DECK_LAYERS_ANCHOR_ID]);
  expect(map.addLayer).toHaveBeenCalledWith({
    id: DECK_LAYERS_ANCHOR_ID,
    type: 'background',
    layout: { visibility: 'none' },
  });
  const overlay = jest.mocked(MapboxOverlay).mock.results[0].value;
  const { layers } = overlay.setProps.mock.calls.at(-1)[0];
  expect(layers.map((l: { props: object }) => l.props)).toEqual([
    { id: 'nft-connections', beforeId: DECK_LAYERS_ANCHOR_ID },
    { id: 'smoke-reach', beforeId: DECK_LAYERS_ANCHOR_ID },
  ]);
});

it('listens for style changes before the control is added, and restores a dropped anchor', () => {
  map = fakeMap(false);
  render(<DeckGLOverlay layers={[]} />);
  expect(map.layers).toEqual([]); // style still loading

  // Our styledata handler is in place before deck.gl's (added with the control).
  expect(map.on.mock.invocationCallOrder[0]).toBeLessThan(
    map.addControl.mock.invocationCallOrder[0],
  );

  map.loaded = true;
  map.styledata();
  expect(map.layers).toEqual([DECK_LAYERS_ANCHOR_ID]);

  map.layers = []; // a style swap drops the layers added at runtime
  map.styledata();
  map.styledata();
  expect(map.layers).toEqual([DECK_LAYERS_ANCHOR_ID]);
});

it('registers the listener only on commit and stops listening when removed', () => {
  map = fakeMap(true);
  const { unmount } = render(<DeckGLOverlay layers={[]} />);
  expect(map.on).toHaveBeenCalledTimes(1);
  const handler = map.on.mock.calls[0][1];
  unmount();
  expect(map.off).toHaveBeenCalledWith('styledata', handler);
});
