import type { ExpressionSpecification, LayerSpecification, MapStyleDataEvent } from 'maplibre-gl';
import type { Locale } from '@/i18n/config';

/**
 * Place names in the page's language. The OpenFreeMap styles label places "romaji + 日本語"
 * (name:latin and name:nonlatin); each page shows one language instead, falling back to the
 * local name where the map data has no name in that language.
 */
export const NAME_FIELDS = {
  /** The Japanese name, else the local one. */
  ja: ['coalesce', ['get', 'name:ja'], ['get', 'name']],
  /**
   * The English name, else the Latin-script one (romaji), else the local one. Not the styles'
   * `name_en`: OpenMapTiles defines it as the deprecated "`name:en`, else `name`", so it would
   * put the local script ahead of romaji, and OpenFreeMap's tiles often have an English
   * `name:en` where `name_en` is still the local name.
   */
  en: ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
} satisfies Record<Locale, ExpressionSpecification>;

const NAME_KEY = /^name(?:$|[:_])/;

/** Whether a text-field shows a feature's name (name, name:latin, name_en, "{name}"…). */
function showsName(value: unknown): boolean {
  if (typeof value === 'string') return /\{name(?:[:_][^}]*)?\}/.test(value);
  if (Array.isArray(value) && value[0] === 'get') return NAME_KEY.test(String(value[1]));
  return typeof value === 'object' && value !== null && Object.values(value).some(showsName);
}

/**
 * Ids of the symbol layers that show a name and do not use `field` yet. Other labels (road
 * numbers, house numbers) are left alone.
 */
export function nameLayersToLocalize(
  layers: readonly LayerSpecification[],
  field: ExpressionSpecification,
): string[] {
  const target = JSON.stringify(field);
  return layers
    .filter((layer) => {
      if (layer.type !== 'symbol') return false;
      const current = layer.layout?.['text-field'];
      return showsName(current) && JSON.stringify(current) !== target;
    })
    .map((layer) => layer.id);
}

const localizer =
  (field: ExpressionSpecification) =>
  ({ target: map }: MapStyleDataEvent): void => {
    for (const id of nameLayersToLocalize(map.getStyle()?.layers ?? [], field)) {
      map.setLayoutProperty(id, 'text-field', field);
    }
  };

/**
 * `styledata` handlers by page language. They run on every style change: the day/night style
 * swap is a diff that puts the style's own labels back.
 */
export const localizeNameLabels = {
  ja: localizer(NAME_FIELDS.ja),
  en: localizer(NAME_FIELDS.en),
} satisfies Record<Locale, (event: MapStyleDataEvent) => void>;
