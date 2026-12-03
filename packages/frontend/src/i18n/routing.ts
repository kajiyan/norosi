import { defineRouting } from 'next-intl/routing';
import { defaultLocale, locales } from './config';

export const routing = defineRouting({
  locales,
  defaultLocale,
  localePrefix: 'as-needed',
  // next-intl only maps URL ↔ locale. Language detection and the saved choice are
  // NOROSI's own (proxy.ts and the language switch), and next-intl's Link header would
  // replace Next's font-preload Link header.
  localeDetection: false,
  localeCookie: false,
  alternateLinks: false,
});
