import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { catalogs } from './messages';
import { routing } from './routing';

// Resolved through the `next-intl/config` alias in next.config.ts (Turbopack and webpack).
// No timeZone: dates are formatted in the browser (lib/date.ts), never through next-intl,
// because the server runs in UTC.
export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  return { locale, messages: catalogs[locale] };
});
