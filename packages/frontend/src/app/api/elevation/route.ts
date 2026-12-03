import { NextRequest, NextResponse } from 'next/server';
import type { Redis } from '@upstash/redis';
import { cellToLatLng, latLngToCell } from 'h3-js';
import { GeographicValidator } from '@/lib/validation/GeographicValidator';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy, type PolicyRateLimitResult } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';
import { ErrorCode } from '@/lib/errors/SecureErrorHandler';
import { rawElevationWithFallback, rawGSIElevationOnly } from '@/lib/elevation/serverFetchers';
import { emitElevationProxyFailure } from '@/lib/observability/emfMetrics';

const NO_STORE_HEADER = { 'Cache-Control': 'no-store' } as const;
const CDN_CACHE_HEADER = {
  'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
} as const;

const CACHE_KEY_PREFIX = 'norosi:elev:r11';
/** 30 days in seconds. Elevation is effectively static so a long TTL is safe. */
const CACHE_TTL_SECONDS = 30 * 86_400;
// Upstream fetch timeouts are managed inside `serverFetchers.ts` as
// per-attempt budgets (`GSI_BUDGET_MS`, `OPEN_METEO_BUDGET_MS`,
// `AR_GSI_BUDGET_MS`). A single route-level `AbortController` would alias the
// abort signal across both GSI and the Open-Meteo fallback (Codex PR #124
// review), so the route no longer creates one — total bound is 10 s default
// (5+5) or 8 s AR.

type ProxyMode = 'default' | 'ar';
type ProxySource = 'gsi' | 'open-meteo' | 'default';

interface ProxyResponseBody {
  elevation: number;
  source: ProxySource;
  /**
   * True when the response was served from the origin Lambda's Upstash L2
   * cache. Does NOT reflect CloudFront/browser cache state — both can cache
   * the entire 200 verbatim and still report `cached:false` until the next
   * origin miss writes back as `cached:true`.
   */
  cached: boolean;
}

interface CachedEntry {
  elevation: number;
  source: Exclude<ProxySource, 'default'>;
}

/**
 * Lazy Redis client. Returns null when Upstash env vars are unset so local
 * dev works without a configured cache. Importantly: we do NOT use
 * `getNonceConsumeStore()` here — the nonce store has consume-once semantics
 * that don't match our cache use case.
 */
function getElevationCacheClient(): Redis | null {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return null;
  }
  // Use require so test runs that don't have Upstash env-vars never load
  // the ESM @upstash/redis package eagerly.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getUpstashClient } = require('@/lib/stores/upstash/upstashClient');
  return getUpstashClient();
}

function parseMode(raw: string | null): ProxyMode | null {
  if (raw === null) return 'default';
  if (raw === 'default' || raw === 'ar') return raw;
  return null;
}

/**
 * Strictly parse a query-string number. Rejects:
 *   - missing / empty
 *   - `Number.parseFloat('35abc')` style partial-numeric strings
 *   - NaN / Infinity
 * Returns `null` for any of the above so the caller emits a 400 (PR #124 review).
 */
function parseFiniteQueryNumber(raw: string | null): number | null {
  if (raw === null) return null;
  if (raw.trim() === '') return null;
  // `Number()` (unlike `Number.parseFloat`) rejects partial-numeric strings:
  // `Number('35abc')` is `NaN`, while `Number.parseFloat('35abc')` is `35`.
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function buildValidationError(message: string, details: string[], requestId: string): NextResponse {
  return NextResponse.json(
    {
      error: ErrorCode.VALIDATION_FAILED,
      message,
      details,
      timestamp: new Date().toISOString(),
      requestId,
    },
    { status: 400, headers: NO_STORE_HEADER },
  );
}

function buildOkResponse(
  body: ProxyResponseBody,
  rateLimit: PolicyRateLimitResult,
  options: { cdnCacheable: boolean },
): NextResponse {
  // Caller-specific quota headers must NOT be attached to CDN-cacheable
  // responses: CloudFront and browsers replay cached headers verbatim, so the
  // first caller's quota would be served to subsequent unrelated callers
  // (Codex PR #124 review). They are emitted together only on the no-store
  // fallback response computed for this exact request.
  const headers: Record<string, string> = options.cdnCacheable
    ? { ...CDN_CACHE_HEADER }
    : { ...NO_STORE_HEADER, ...rateLimitSuccessHeaders(rateLimit) };
  return NextResponse.json(body, { headers });
}

/**
 * Server-side elevation proxy (Issue #61).
 *
 * Pipeline:
 *   1. Validate coords + mode.
 *   2. Rate-limit per IP (30/min).
 *   3. Compute H3 r11 cell + cell-center coords (deterministic cache key).
 *   4. L2 cache (Upstash) lookup — fail-open on cache errors.
 *   5. Upstream fetch via raw fetchers (no in-process cache to avoid
 *      mixing with the 0.02° client cache still used by ElevationService).
 *   6. Cache write (skipping the AR 1.6m fallback).
 *   7. Respond — `Cache-Control: public` only on real-data 200s; everything
 *      else (AR fallback, validation, rate-limit, 503) is `no-store` so the
 *      CDN never freezes a fallback sentinel.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();
  const url = new URL(request.url);
  const latParam = url.searchParams.get('lat');
  const lonParam = url.searchParams.get('lon');
  const modeParam = url.searchParams.get('mode');

  if (latParam === null || lonParam === null) {
    return buildValidationError(
      'Missing required query parameters',
      ['lat and lon are required'],
      requestId,
    );
  }

  const lat = parseFiniteQueryNumber(latParam);
  const lon = parseFiniteQueryNumber(lonParam);
  if (lat === null || lon === null) {
    return buildValidationError(
      'Invalid coordinates',
      ['lat and lon must be finite numeric values'],
      requestId,
    );
  }
  const coordinateValidation = GeographicValidator.validateCoordinates(lat, lon);
  if (!coordinateValidation.isValid) {
    return buildValidationError('Invalid coordinates', coordinateValidation.errors, requestId);
  }
  const { normalizedLat, normalizedLon } = coordinateValidation;

  const mode = parseMode(modeParam);
  if (mode === null) {
    return buildValidationError('Invalid mode', ['mode must be "default" or "ar"'], requestId);
  }

  // Rate-limit per IP.
  const clientId = getClientId(request);
  const rateLimit = await checkRateLimitPolicy('ELEVATION_IP', clientId);
  const blocked = rateLimitErrorResponse(rateLimit, {
    requestId,
    message429: 'Too many elevation requests. Please try again later.',
  });
  if (blocked) return blocked;

  // Deterministic cache key + cell-center coords (so two users in the same
  // r11 cell get the same elevation regardless of who arrived first).
  const h3r11 = latLngToCell(normalizedLat!, normalizedLon!, 11);
  const [cellLat, cellLon] = cellToLatLng(h3r11);
  const cacheKey = `${CACHE_KEY_PREFIX}:${h3r11}:${mode}`;

  const cacheClient = getElevationCacheClient();

  // L2 cache lookup — fail-open on cache errors. Do not log h3r11 (coarse
  // location identifier).
  if (cacheClient) {
    try {
      const cached = await cacheClient.get<CachedEntry>(cacheKey);
      if (cached) {
        return buildOkResponse(
          { elevation: cached.elevation, source: cached.source, cached: true },
          rateLimit,
          { cdnCacheable: true },
        );
      }
    } catch (cacheError) {
      console.warn('[elevation-proxy] upstash get failed', {
        requestId,
        mode,
        errorName: (cacheError as Error).constructor.name,
      });
    }
  }

  try {
    // No route-level AbortController here: a single shared signal would alias
    // GSI's timeout abort into the Open-Meteo fallback (Codex PR #124 review).
    // Per-upstream timeouts live in `serverFetchers.ts` (`withBudget`).
    let result: { elevation: number; source: ProxySource };
    if (mode === 'default') {
      result = await rawElevationWithFallback(cellLat, cellLon);
    } else {
      result = await rawGSIElevationOnly(cellLat, cellLon);
    }

    // Cache only real-data responses. The 'default' AR fallback (1.6m) is
    // intentionally NOT cached so a transient GSI outage does not freeze a
    // sentinel for 30 days.
    if (cacheClient && result.source !== 'default') {
      const entry: CachedEntry = {
        elevation: result.elevation,
        source: result.source,
      };
      try {
        await cacheClient.set(cacheKey, entry, { ex: CACHE_TTL_SECONDS });
      } catch (cacheError) {
        console.warn('[elevation-proxy] upstash set failed', {
          requestId,
          mode,
          errorName: (cacheError as Error).constructor.name,
        });
      }
    }

    // CDN cache only for real data. AR's 1.6m sentinel uses no-store so the
    // CDN does not freeze a fallback value.
    return buildOkResponse(
      { elevation: result.elevation, source: result.source, cached: false },
      rateLimit,
      { cdnCacheable: result.source !== 'default' },
    );
  } catch (error) {
    console.error('[elevation-proxy] all sources failed', {
      requestId,
      mode,
      errorName: (error as Error).constructor.name,
    });
    emitElevationProxyFailure(mode, error);

    return NextResponse.json(
      {
        error: ErrorCode.SERVICE_UNAVAILABLE,
        message: 'Elevation service temporarily unavailable',
        timestamp: new Date().toISOString(),
        requestId,
      },
      { status: 503, headers: NO_STORE_HEADER },
    );
  }
}
