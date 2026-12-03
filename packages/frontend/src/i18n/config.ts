/**
 * Locales NOROSI serves. Kept free of next-intl imports so next.config.ts and tests can
 * use it.
 *
 * Japanese is the default (unprefixed URLs); English lives under /en, and /ja/… redirects
 * to the unprefixed URL. src/proxy.ts detects the language only while this is 'ja'.
 */
export const locales = ['ja', 'en'] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = 'ja';

/**
 * The language the visitor picked with the language switch (POST /api/locale sets it for
 * one year). The proxy reads it on a page load from outside the site.
 */
export const LOCALE_COOKIE = 'norosi_locale';

/**
 * Crawlers, link-preview fetchers and headless browsers. They get no first-visit
 * Information dialog and no language detection (so they see the Japanese default and its
 * hreflang links). `[^u]bot` leaves CUBOT phones alone; no lookbehind, because Safari
 * before 16.4 cannot parse it.
 */
export const BOT_USER_AGENT =
  /(?:^|[^u])bot|crawl|spider|slurp|facebookexternalhit|preview|scrap|whatsapp|mastodon|cardyb|lighthouse|headless/i;

const LOCALE_PREFIX = new RegExp(`^/(?:${locales.join('|')})(?=/|$)`);

/**
 * Splits a leading locale segment off a pathname: '/ja/ar' → { prefix: '/ja', path: '/ar' },
 * '/ar' → { prefix: '', path: '/ar' }. For code that compares or maps paths outside
 * React (analytics, the AR exit guard).
 */
export function splitLocale(pathname: string): { prefix: string; path: string } {
  const match = LOCALE_PREFIX.exec(pathname);
  if (!match) return { prefix: '', path: pathname };
  return { prefix: match[0], path: pathname.slice(match[0].length) || '/' };
}
