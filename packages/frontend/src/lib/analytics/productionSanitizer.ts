/**
 * Production analytics sanitizers (Issue #156 PR-B).
 *
 * On the public production hosts, Google Analytics must not receive precise
 * location data or public pseudonymous identifiers (wallet addresses, token /
 * tree IDs, tx hashes) that are unnecessary for ordinary usage measurement —
 * NOROSI's tokenId reversibly encodes exact coordinates, and route paths /
 * titles / referrers can carry all of the above. This module maps every
 * dynamic route onto a fixed, non-identifying template and title, and reduces
 * referrers to templates (same-origin) or bare origins (external).
 *
 * FAIL-CLOSED: anything unknown, malformed, or undecodable resolves to
 * `/other` / `Other` / `''` — never a raw path, title, or referrer.
 *
 * This is data minimization, not secrecy: the excluded values are public
 * on-chain identifiers; we simply avoid creating new links between GA4
 * browser/session data and public blockchain activity.
 */

import { splitLocale } from '@/i18n/config';

/** Canonical origin sent as `page_location` for every production event. */
export const PRODUCTION_ANALYTICS_ORIGIN = 'https://norosi.xyz';

/** Hosts where the production analytics transform applies. */
const PRODUCTION_HOSTS = new Set(['norosi.xyz', 'www.norosi.xyz']);

export function isProductionAnalyticsHost(hostname: string): boolean {
  return PRODUCTION_HOSTS.has(hostname);
}

export interface SafeRoute {
  pagePath: string;
  pageTitle: string;
}

const OTHER: SafeRoute = { pagePath: '/other', pageTitle: 'Other' };

// Same shape the catch-all coords route accepts (see lib/navigation/arBoundary.ts):
// `@lat,lon[,<zoom>z]`, decoded.
const COORDS_SEGMENT = /^@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?z)?$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CHAIN_SEGMENT = /^[a-z][a-z0-9_-]*$/i;
const TOKEN_ID_SEGMENT = /^\d+$/;
const TREE_ID_SEGMENT = /^[\w-]+$/;

/**
 * Map a location pathname onto a fixed route template + title.
 *
 * Input is expected to be a pathname, but query strings / hashes are stripped
 * defensively so they can never survive into `page_location`.
 */
export function sanitizeProductionRoute(pathname: string): SafeRoute {
  if (typeof pathname !== 'string' || pathname === '') return OTHER;

  // Defensive: a pathname must not carry query/hash, but never trust that.
  let path = pathname.split(/[?#]/)[0];

  // Percent-encoded segments (e.g. `%40` for `@`) must decode before matching;
  // an undecodable path is malformed → fail closed.
  try {
    path = decodeURIComponent(path);
  } catch {
    return OTHER;
  }

  if (!path.startsWith('/')) return OTHER;
  // Normalize a single trailing slash (except root).
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);

  // Locale-prefixed URLs (/ja/…, /en/…) keep their prefix on the template, so
  // reports can still split by language; the rest is matched as usual.
  const { prefix, path: unprefixed } = splitLocale(path);
  const route = routeTemplate(unprefixed);
  if (!prefix || route === OTHER) return route;
  return {
    pagePath: route.pagePath === '/' ? prefix : prefix + route.pagePath,
    pageTitle: route.pageTitle,
  };
}

/** Route template for a decoded, normalized pathname without a locale prefix. */
function routeTemplate(path: string): SafeRoute {
  if (path === '/') return { pagePath: '/', pageTitle: 'Map' };
  if (path === '/ar') return { pagePath: '/ar', pageTitle: 'AR' };
  if (path === '/privacy') return { pagePath: '/privacy', pageTitle: 'Privacy Policy' };
  if (path === '/collection') return { pagePath: '/collection', pageTitle: 'Collection' };

  const segments = path.slice(1).split('/');

  // `/@lat,lon[,<zoom>z]` — the map catch-all with coordinates in the URL.
  if (segments.length === 1 && COORDS_SEGMENT.test(segments[0])) {
    return { pagePath: '/', pageTitle: 'Map' };
  }

  // `/ar/@lat,lon[,<zoom>z]`
  if (segments.length === 2 && segments[0] === 'ar' && COORDS_SEGMENT.test(segments[1])) {
    return { pagePath: '/ar', pageTitle: 'AR' };
  }

  // `/collection/0x…` — wallet address in the URL.
  if (segments.length === 2 && segments[0] === 'collection' && EVM_ADDRESS.test(segments[1])) {
    return { pagePath: '/collection/:address', pageTitle: 'Collection' };
  }

  // `/item/:chain/:contract/:token` — tokenId reversibly encodes coordinates.
  if (
    segments.length === 4 &&
    segments[0] === 'item' &&
    CHAIN_SEGMENT.test(segments[1]) &&
    EVM_ADDRESS.test(segments[2]) &&
    TOKEN_ID_SEGMENT.test(segments[3])
  ) {
    return { pagePath: '/item/:chain/:contract/:token', pageTitle: 'Item' };
  }

  // `/history/:chain/:contract/:tree`
  if (
    segments.length === 4 &&
    segments[0] === 'history' &&
    CHAIN_SEGMENT.test(segments[1]) &&
    EVM_ADDRESS.test(segments[2]) &&
    TREE_ID_SEGMENT.test(segments[3])
  ) {
    return { pagePath: '/history/:chain/:contract/:tree', pageTitle: 'History' };
  }

  return OTHER;
}

/**
 * Sanitize the referrer NOROSI itself reports as `page_referrer`.
 *
 * - Same-origin (a production host) → canonical origin + route template, so
 *   in-app navigation source is preserved without coordinates/identifiers.
 * - External → origin only (never its path/query/hash).
 * - Empty/invalid → `''`.
 */
export function sanitizeReferrer(referrer: string): string {
  if (!referrer) return '';
  try {
    const url = new URL(referrer);
    if (isProductionAnalyticsHost(url.hostname)) {
      return `${PRODUCTION_ANALYTICS_ORIGIN}${sanitizeProductionRoute(url.pathname).pagePath}`;
    }
    return url.origin;
  } catch {
    return '';
  }
}

// ---------- Value normalization (fixed enums; unknown → 'other') ----------

const KNOWN_MINTING_ERROR_CODES = new Set([
  'API_ERROR',
  'NETWORK_ERROR',
  'VALIDATION_ERROR',
  'WALLET_REJECTED',
  'INSUFFICIENT_FUNDS',
  'H3_MISMATCH',
  'SIGNATURE_INVALID',
  'SIGNATURE_MALFORMED',
  'TOKEN_EXISTS',
  'TREE_FULL',
  'CONTRACT_PAUSED',
  'CONTRACT_ERROR',
  'CONTRACT_MISMATCH',
  'RPC_ERROR',
  'TIMEOUT',
  'CANCELLED',
  'AUTH_REQUIRED',
  'AUTH_UNAVAILABLE',
  'WALLET_RESPONSE_LOST',
  'UNKNOWN_ERROR',
]);

/** `error_type` → a known MintingErrorCode, else 'other'. */
export function normalizeErrorType(value: unknown): string {
  return typeof value === 'string' && KNOWN_MINTING_ERROR_CODES.has(value) ? value : 'other';
}

/** `wallet_type` (connector name) → safe | base_account | metamask | walletconnect | other. */
export function normalizeWalletType(value: unknown): string {
  if (typeof value !== 'string') return 'other';
  const v = value.toLowerCase().replace(/[\s_-]/g, '');
  if (v.includes('metamask')) return 'metamask';
  if (v.includes('walletconnect')) return 'walletconnect';
  if (v.includes('baseaccount') || v === 'base') return 'base_account';
  if (v.includes('safe')) return 'safe';
  return 'other';
}

/** `network` → polygon | other (production transform — no testnet value belongs in it). */
export function normalizeNetwork(value: unknown): string {
  return typeof value === 'string' && value.toLowerCase() === 'polygon' ? 'polygon' : 'other';
}

const KNOWN_MAP_ERROR_COMPONENTS = new Set(['map', 'marker', 'cluster', 'connection']);

/** `map_error.component` → map | marker | cluster | connection | other. */
export function normalizeMapErrorComponent(value: unknown): string {
  return typeof value === 'string' && KNOWN_MAP_ERROR_COMPONENTS.has(value) ? value : 'other';
}
