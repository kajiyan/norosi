import 'server-only';
import type { Locale } from './config';
import en from './messages/en';
import ja from './messages/ja';

/**
 * Every message, per locale. `en` is the source of truth and stays byte-identical to
 * the copy it replaced; `ja` must have exactly the same keys (messages.test.ts).
 */
export const catalogs: Record<Locale, typeof en> = { en, ja };

/**
 * The namespaces sent to the browser. Metadata and NotFound are read only by server
 * components, so they stay out of every page's payload.
 */
const SERVER_ONLY = new Set(['Metadata', 'NotFound']);

export function clientMessages(locale: Locale) {
  return Object.fromEntries(
    Object.entries(catalogs[locale]).filter(([namespace]) => !SERVER_ONLY.has(namespace)),
  ) as Omit<typeof en, 'Metadata' | 'NotFound'>;
}
