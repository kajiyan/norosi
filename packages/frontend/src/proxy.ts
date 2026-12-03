import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import {
  BOT_USER_AGENT,
  LOCALE_COOKIE,
  defaultLocale,
  splitLocale,
  type Locale,
} from './i18n/config';
import { routing } from './i18n/routing';

/**
 * Maps each page URL to its locale: unprefixed URLs are rewritten to the default
 * locale, and a prefixed default locale redirects to the unprefixed URL. Runs in the
 * server Lambda on SST/OpenNext (see packages/infra/DEPLOYMENT.md).
 */
const intl = createMiddleware(routing);

/**
 * The browser's preferred language from Accept-Language: the tag with the highest q
 * (the first one on a tie), lower-cased; null for no header or only `*`.
 */
export function firstLanguage(header: string | null): string | null {
  let best: string | null = null;
  let bestQ = 0;
  for (const part of (header ?? '').split(',')) {
    const [tag, ...params] = part.trim().split(';');
    const q = Number(params.find((p) => p.trim().startsWith('q='))?.split('=')[1] ?? 1);
    if (tag && tag !== '*' && q > bestQ) {
      best = tag.toLowerCase();
      bestQ = q;
    }
  }
  return best;
}

/**
 * The language for a page load that arrives from outside on an unprefixed URL: the
 * visitor's saved choice (the norosi_locale cookie, set by the language switch), else the
 * browser's first language (Japanese, or no header, gives Japanese; anything else English).
 * null keeps the URL's language: /en/… always names English, and in-app navigations, RSC
 * and prefetch requests, bots and link previews, and non-GET requests are never redirected.
 */
export function detectLocale(request: NextRequest): Locale | null {
  // Reverting the default to English switches detection off instead of looping.
  if (defaultLocale !== 'ja') return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (splitLocale(request.nextUrl.pathname).prefix) return null;

  const headers = request.headers;
  // Browser prefetches (link rel=prefetch, speculation rules) are not page loads yet.
  if (headers.get('purpose') === 'prefetch' || headers.get('sec-purpose')?.includes('prefetch')) {
    return null;
  }
  // A page load (not an asset or fetch), coming from outside the site. RSC fetches and
  // router prefetches are same-origin fetch() calls, so this leaves them alone (Next strips
  // their rsc / next-router-prefetch headers before the proxy runs). Without Fetch Metadata
  // (older browsers) fall back to Accept and Referer.
  const dest = headers.get('sec-fetch-dest');
  if (dest ? dest !== 'document' : !headers.get('accept')?.includes('text/html')) return null;
  const site = headers.get('sec-fetch-site');
  if (site ? site !== 'none' && site !== 'cross-site' : isSameSiteReferer(request)) return null;
  if (BOT_USER_AGENT.test(headers.get('user-agent') ?? '')) return null;

  const saved = request.cookies.get(LOCALE_COOKIE)?.value;
  if (saved === 'ja' || saved === 'en') return saved;
  const language = firstLanguage(headers.get('accept-language'));
  return language === null || language === 'ja' || language.startsWith('ja-') ? 'ja' : 'en';
}

function isSameSiteReferer(request: NextRequest): boolean {
  const referer = request.headers.get('referer');
  if (!referer) return false;
  try {
    return new URL(referer).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

export default function proxy(request: NextRequest) {
  try {
    if (detectLocale(request) === 'en') {
      const url = request.nextUrl.clone();
      url.pathname = url.pathname === '/' ? '/en' : `/en${url.pathname}`;
      const response = NextResponse.redirect(url, 307);
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    }
  } catch {
    // Detection is a convenience: on any failure the URL's language stands.
  }
  return intl(request);
}

export const config = {
  matcher: [
    // Pages: everything except API routes, Next internals, public/ top-level
    // directories (served from S3 by the CDN) and files.
    '/((?!api|_next|(?:images|vendor)(?:/|$)|.*\\..*).*)',
    // Coordinate URLs contain dots, so the entry above skips them. OpenNext matches
    // the raw path, so the %40-encoded form needs its own alternative.
    '/((?:(?:en|ja)/)?(?:ar/)?(?:@|%40)[^/]+)',
  ],
};
