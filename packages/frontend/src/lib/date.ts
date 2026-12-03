/**
 * Date formatting utilities for the app, in the viewer's time zone.
 * The NFT image formats its own date, in UTC: Fumi.sol formatTimestamp.
 */

import type { Locale } from '@/i18n/config';

/**
 * Format Unix timestamp to "30 SEP.2025 20:32" format, in the viewer's time zone.
 * The app's own compact format: the NFT image (Fumi.sol formatTimestamp) writes the same
 * moment as an English date in UTC ("SEPT. 30, 2025 11:32 UTC").
 *
 * @param unixSeconds - Unix timestamp in seconds (string or number)
 * @returns Formatted date string (e.g., "30 SEP.2025 20:32")
 */
export function formatMintTimestamp(unixSeconds: string | number): string {
  const timestamp = typeof unixSeconds === 'string' ? parseInt(unixSeconds, 10) : unixSeconds;
  const date = new Date(timestamp * 1000);
  const day = date.getDate();
  const month = getMonthAbbreviation(date.getMonth() + 1); // 1-indexed
  const year = date.getFullYear();
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${day} ${month} ${year} ${hours}:${minutes}`;
}

/**
 * Month abbreviation for formatMintTimestamp (the app's format, not the NFT image's)
 *
 * @param month - Month number (1-12)
 * @returns Month abbreviation (e.g., "JAN.", "FEB.")
 */
function getMonthAbbreviation(month: number): string {
  const abbrs = [
    'JAN.',
    'FEB.',
    'MAR.',
    'APR.',
    'MAY',
    'JUN',
    'JUL',
    'AUG.',
    'SEP.',
    'OCT.',
    'NOV.',
    'DEC.',
  ];
  return abbrs[month - 1] || 'JAN.';
}

/**
 * Format Unix timestamp to full date with day name, in the browser's time zone
 * (see formatFullDateTime).
 *
 * @param unixSeconds - Unix timestamp in seconds (string or number)
 * @param locale - Active locale (`useLocale()`)
 * @returns Full formatted date string
 */
export function formatFullDate(unixSeconds: string | number, locale: Locale): string {
  const timestamp = typeof unixSeconds === 'string' ? parseInt(unixSeconds, 10) : unixSeconds;
  return formatFullDateTime(new Date(timestamp * 1000), locale);
}

/**
 * Format a date with day name and seconds, in the browser's time zone: the map's vertical
 * clock and the item page.
 * en: "Thursday 19 June 2025 20:32:51" · ja: "2025年6月19日 木曜日 20:32:51"
 *
 * @param date - The date to format
 * @param locale - Active locale (`useLocale()`)
 * @param options.vertical - The Japanese vertical-clock style (the map clock):
 *   2025年6月19日（木）20時32分51秒. The short weekday in brackets and 時分秒 read naturally
 *   in vertical text, where a colon has no good upright form. English ignores it.
 * @returns Full formatted date string, or '' for an invalid date
 */
export function formatFullDateTime(
  date: Date,
  locale: Locale,
  { vertical = false }: { vertical?: boolean } = {},
): string {
  // Intl throws a RangeError on an invalid date, which would crash the page.
  if (Number.isNaN(date.getTime())) return '';
  // Pinned Intl locales keep the English output byte-identical to the old hand-built names.
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', options).format(date);

  const weekday = format({ weekday: 'long' });
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const seconds = date.getSeconds().toString().padStart(2, '0');
  const time = `${hours}:${minutes}:${seconds}`;

  if (locale === 'ja') {
    const ymd = format({ year: 'numeric', month: 'long', day: 'numeric' });
    if (vertical) {
      return `${ymd}（${format({ weekday: 'short' })}）${hours}時${minutes}分${seconds}秒`;
    }
    return `${ymd} ${weekday} ${time}`;
  }
  return `${weekday} ${date.getDate()} ${format({ month: 'long' })} ${date.getFullYear()} ${time}`;
}

/** Keys of `Common.time` that formatRelativeTime uses. */
type RelativeTimeKey = 'justNow' | 'minutesAgo' | 'hoursAgo' | 'daysAgo' | 'monthsAgo' | 'yearsAgo';

/**
 * Format Unix timestamp to relative time (e.g., "2 hours ago", "3 days ago")
 *
 * @param unixSeconds - Unix timestamp in seconds (string or number)
 * @param t - Translator for `Common.time` (`useTranslations('Common.time')`)
 * @returns Relative time string
 */
export function formatRelativeTime(
  unixSeconds: string | number,
  t: (key: RelativeTimeKey, values?: { count: number }) => string,
): string {
  const timestamp = typeof unixSeconds === 'string' ? parseInt(unixSeconds, 10) : unixSeconds;
  const now = Date.now();
  const diff = now - timestamp * 1000;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);

  if (years > 0) return t('yearsAgo', { count: years });
  if (months > 0) return t('monthsAgo', { count: months });
  if (days > 0) return t('daysAgo', { count: days });
  if (hours > 0) return t('hoursAgo', { count: hours });
  if (minutes > 0) return t('minutesAgo', { count: minutes });
  return t('justNow');
}
