/**
 * @jest-environment node
 */
import { IntlMessageFormat } from 'intl-messageformat';
import { TYPE, parse, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import { catalogs } from '../messages';

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((out, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string'
      ? { ...out, [path]: value }
      : { ...out, ...flatten(value, path) };
  }, {});
}

/** Argument names, tag names and argument types used by one ICU message. */
function shape(message: string) {
  const args = new Set<string>();
  const tags = new Set<string>();
  const types = new Set<number>();
  const walk = (elements: MessageFormatElement[]) => {
    for (const el of elements) {
      types.add(el.type);
      if (el.type === TYPE.tag) {
        tags.add(el.value);
        walk(el.children);
      } else if (el.type !== TYPE.literal && el.type !== TYPE.pound) {
        args.add(el.value);
      }
      if ('options' in el) for (const option of Object.values(el.options)) walk(option.value);
    }
  };
  walk(parse(message));
  return { args, tags, types };
}

const en = flatten(catalogs.en as unknown as Tree);
const ja = flatten(catalogs.ja as unknown as Tree);

describe('message catalogs', () => {
  it('ja has exactly the keys of en', () => {
    expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
  });

  it('no en message is empty', () => {
    expect(Object.entries(en).filter(([, value]) => value.trim() === '')).toEqual([]);
  });

  describe.each(Object.keys(en))('%s', (key) => {
    it('parses and formats in both locales with the same tags and a subset of the arguments', () => {
      const source = shape(en[key]);
      const target = shape(ja[key]);
      // Dropping a tag would silently lose e.g. a policy link in Japanese.
      expect([...target.tags].sort()).toEqual([...source.tags].sort());
      expect([...target.args].filter((arg) => !source.args.has(arg))).toEqual([]);
      // The server formats in UTC, so dates and times are formatted in the browser.
      for (const type of [...source.types, ...target.types]) {
        expect([TYPE.date, TYPE.time]).not.toContain(type);
      }
      for (const [locale, message] of [
        ['en', en[key]],
        ['ja', ja[key]],
      ] as const) {
        const values: Record<string, unknown> = {};
        for (const arg of source.args) values[arg] = 1;
        for (const tag of source.tags) values[tag] = (chunks: unknown) => chunks;
        expect(() => new IntlMessageFormat(message, locale).format(values)).not.toThrow();
      }
    });
  });
});

// Mechanical style-guide rules for translated Japanese (docs/i18n-style-guide.md).
// Values still copied from English are skipped until they are translated.
const FORBIDDEN_IN_JA: Array<[RegExp, string]> = [
  [/\.\.\./, 'use 「……」, not ASCII "..."'],
  [/[!?]/, 'use full-width ！？'],
  [/[〜※①-⑳]/, 'no 〜, ※ or circled numbers'],
  [/狼煙/, 'write のろし, not 狼煙'],
  [/ののろし/, 'avoid の + のろし'],
  [
    /ビーコン|シグナル|中継|鋳造|点火|系譜|家系図|財布|可視範囲|インフォメーション|ノロシ/,
    'glossary: word not used',
  ],
];

describe('Japanese style rules', () => {
  const translated = Object.entries(ja).filter(([key, value]) => value !== en[key]);

  it.each(FORBIDDEN_IN_JA)('translated ja has no %s', (pattern, rule) => {
    const offenders = translated.filter(([, value]) => pattern.test(value)).map(([key]) => key);
    expect({ rule, offenders }).toEqual({ rule, offenders: [] });
  });

  it('every … comes in pairs (……)', () => {
    const offenders = translated
      .filter(([, value]) => /(?<!…)…(?!…)/.test(value))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('every Errors.* message ends with 「。」 (errors are full polite sentences)', () => {
    const offenders = translated
      .filter(([key, value]) => key.startsWith('Errors.') && !value.endsWith('。'))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
