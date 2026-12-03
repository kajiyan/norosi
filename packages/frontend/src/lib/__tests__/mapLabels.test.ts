import type { LayerSpecification, MapStyleDataEvent } from 'maplibre-gl';
import { NAME_FIELDS, localizeNameLabels, nameLayersToLocalize } from '../mapLabels';

// text-field expressions as the OpenFreeMap positron/dark styles write them.
const PLACE_NAME = [
  'case',
  ['has', 'name:nonlatin'],
  ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']],
  ['coalesce', ['get', 'name_en'], ['get', 'name']],
];
const ROAD_NAME = [
  'case',
  ['has', 'name:nonlatin'],
  ['concat', ['get', 'name:latin'], ' ', ['get', 'name:nonlatin']],
  ['coalesce', ['get', 'name_en'], ['get', 'name']],
];

const symbol = (id: string, layout: Record<string, unknown>) => ({
  id,
  type: 'symbol',
  source: 'openmaptiles',
  'source-layer': 'place',
  layout,
});

const LAYERS = [
  { id: 'background', type: 'background', paint: { 'background-color': '#fff' } },
  symbol('label_city', { 'text-field': PLACE_NAME, 'text-font': ['Noto Sans Regular'] }),
  symbol('highway-name-major', { 'text-field': ROAD_NAME }),
  symbol('highway-shield-non-us', { 'text-field': ['to-string', ['get', 'ref']] }),
  symbol('legacy_tokens', { 'text-field': '{name:latin}\n{name:nonlatin}' }),
  symbol('housenumber', { 'text-field': '{housenumber}' }),
  symbol('road_oneway', { 'icon-image': 'arrow' }),
  symbol('already_ja', { 'text-field': NAME_FIELDS.ja }),
] as LayerSpecification[];

function fakeMap(layers: LayerSpecification[] | undefined) {
  const map = {
    getStyle: () => (layers ? { version: 8, sources: {}, layers } : undefined),
    setLayoutProperty: jest.fn((id: string, name: string, value: unknown) => {
      const layer = layers?.find((l) => l.id === id) as { layout: Record<string, unknown> };
      layer.layout[name] = value;
    }),
  };
  return { map, event: { target: map } as unknown as MapStyleDataEvent };
}

describe('nameLayersToLocalize', () => {
  it('picks the symbol layers that show a name, and leaves road numbers and others alone', () => {
    expect(nameLayersToLocalize(LAYERS, NAME_FIELDS.ja)).toEqual([
      'label_city',
      'highway-name-major',
      'legacy_tokens',
    ]);
    // A layer already in Japanese still shows a name, so English takes it over.
    expect(nameLayersToLocalize(LAYERS, NAME_FIELDS.en)).toEqual([
      'label_city',
      'highway-name-major',
      'legacy_tokens',
      'already_ja',
    ]);
  });

  it('reads one language: Japanese, else the local name', () => {
    expect(NAME_FIELDS.ja).toEqual(['coalesce', ['get', 'name:ja'], ['get', 'name']]);
  });

  it('reads one language: English, else romaji, else the local name', () => {
    expect(NAME_FIELDS.en).toEqual([
      'coalesce',
      ['get', 'name:en'],
      ['get', 'name:latin'],
      ['get', 'name'],
    ]);
  });
});

describe.each(['ja', 'en'] as const)('localizeNameLabels.%s', (locale) => {
  const field = NAME_FIELDS[locale];

  it('rewrites the name layers once; a later styledata event changes nothing', () => {
    const layers = JSON.parse(JSON.stringify(LAYERS)) as LayerSpecification[];
    const { map, event } = fakeMap(layers);

    localizeNameLabels[locale](event);
    expect(map.setLayoutProperty.mock.calls).toEqual(
      nameLayersToLocalize(LAYERS, field).map((id) => [id, 'text-field', field]),
    );
    expect(nameLayersToLocalize(layers, field)).toEqual([]);

    map.setLayoutProperty.mockClear();
    localizeNameLabels[locale](event);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
  });

  it('does nothing while the style is not loaded', () => {
    const { map, event } = fakeMap(undefined);
    expect(() => localizeNameLabels[locale](event)).not.toThrow();
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
  });
});
