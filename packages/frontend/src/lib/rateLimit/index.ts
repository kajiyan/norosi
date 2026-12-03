import { getRateLimitStore } from '@/lib/stores';
import type { RateLimitResult } from '@/lib/stores';
import { emitSharedStoreFailure } from '@/lib/observability/emfMetrics';

function validateStoreResult(result: unknown, limit: number): RateLimitResult {
  if (typeof result !== 'object' || result === null) {
    throw new Error('Invalid rate-limit store result');
  }

  const candidate = result as Record<string, unknown>;
  if (candidate.allowed === true) {
    const remaining = candidate.remaining;
    // Every allowed check has already consumed one request, so the largest
    // possible remaining value is limit - 1.
    if (
      typeof remaining !== 'number' ||
      !Number.isSafeInteger(remaining) ||
      remaining < 0 ||
      remaining >= limit
    ) {
      throw new Error('Invalid rate-limit store result');
    }
    return result as RateLimitResult;
  }

  if (
    candidate.allowed === false &&
    candidate.remaining === 0 &&
    typeof candidate.retryAfter === 'number' &&
    Number.isSafeInteger(candidate.retryAfter) &&
    candidate.retryAfter > 0 &&
    (candidate.reason === 'limit-exceeded' || candidate.reason === 'store-unavailable')
  ) {
    return result as RateLimitResult;
  }

  throw new Error('Invalid rate-limit store result');
}

export async function checkRateLimit(
  clientId: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  try {
    const result: unknown = await getRateLimitStore().check(clientId, limit, windowMs);
    return validateStoreResult(result, limit);
  } catch (error) {
    // Fail-closed (Issue #60). The shared store is unreachable so we cannot
    // count requests; serving them anyway would lift rate limiting entirely
    // during the outage and expose the API to brute-force / DoS. Issue #62's
    // EMF emit below feeds the CloudWatch alarm so operators are notified.
    console.error('[NOROSI] Rate limit check failed; request blocked');
    emitSharedStoreFailure('rate-limit-check', error);
    return { allowed: false, remaining: 0, retryAfter: 60, reason: 'store-unavailable' };
  }
}

/**
 * Headers we allow `TRUST_PROXY_HEADER` to nominate. Any other value falls
 * back to the legacy detection chain (with a warn) so a typo does not lock
 * the deploy out of rate limiting entirely.
 */
const TRUSTED_HEADER_ALLOWLIST = [
  'cloudfront-viewer-address',
  'cf-connecting-ip',
  'x-real-ip',
] as const;

/**
 * Strip the source port from a `CloudFront-Viewer-Address` value, returning
 * the bare IP suitable for use as a rate-limit bucket key.
 *
 * Naïve `split(':')[0]` breaks IPv6 — `2001:db8::1:46532` would collapse to
 * `2001` and put every IPv6 visitor into the same bucket. CloudFront's
 * documented format is `<ip>:<port>` with port always present
 * (see https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-cloudfront-headers.html);
 * we recognise three concrete shapes and fall back to the raw string for
 * anything else (preferring a coarse bucket over a corrupted one).
 */
function stripCloudFrontViewerPort(raw: string): string {
  // Bracketed IPv6 form (RFC 5952): `[2001:db8::1]:46532` or `[2001:db8::1]`.
  const bracketed = raw.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return bracketed[1];

  // IPv4 with port: `198.51.100.10:46532`.
  const ipv4 = raw.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4) return ipv4[1];

  // Unbracketed IPv6 with trailing `:port` — the form CloudFront actually
  // sends for IPv6 viewers. Two or more colons means it is not plain IPv4,
  // and a 1–5 digit decimal tail that fits in 16 bits is a port (an IPv6
  // segment is at most 4 hex chars, so a 5-digit decimal segment is
  // unambiguous; the 1–4 digit case is ambiguous but treating it as a port
  // preserves bucket granularity per source IP).
  const colonCount = (raw.match(/:/g) ?? []).length;
  if (colonCount >= 2) {
    const lastColon = raw.lastIndexOf(':');
    const tail = raw.slice(lastColon + 1);
    if (/^\d{1,5}$/.test(tail) && Number(tail) <= 65535) {
      return raw.slice(0, lastColon);
    }
  }

  // Unrecognised format (e.g. bare IPv6 without port, malformed value):
  // return the original string so the bucket key is at least consistent.
  return raw;
}

export function getClientId(request: Request): string {
  const trusted = process.env.TRUST_PROXY_HEADER;
  if (trusted) {
    if ((TRUSTED_HEADER_ALLOWLIST as readonly string[]).includes(trusted)) {
      const raw = request.headers.get(trusted);
      if (!raw) {
        // Header was promised by deploy config but the request lacks it. Bucket
        // all such requests together so they are rate-limited as one source
        // rather than treated as independent unknown IPs (which would bypass
        // limits entirely by simply stripping the header).
        return 'untrusted-no-header';
      }
      // CloudFront viewer address is "<ip>:<port>" — strip the port across
      // IPv4 and IPv6 shapes. Other allowed headers carry a bare IP.
      return trusted === 'cloudfront-viewer-address' ? stripCloudFrontViewerPort(raw) : raw;
    }
    console.warn(
      `[NOROSI] TRUST_PROXY_HEADER='${trusted}' is not in the allowlist (${TRUSTED_HEADER_ALLOWLIST.join(', ')}). ` +
        `Falling back to the legacy detection chain — rate-limit bucketing may be spoofable until this is fixed.`,
    );
  }

  // Legacy chain (when TRUST_PROXY_HEADER is unset, e.g. local dev).
  const forwardedFor = request.headers.get('x-forwarded-for');
  const realIp = request.headers.get('x-real-ip');
  let clientIp = forwardedFor?.split(',')[0]?.trim() || realIp || 'unknown';
  if (clientIp === 'unknown' && process.env.NODE_ENV === 'development') {
    clientIp = '127.0.0.1';
  }
  return clientIp;
}

// For testing
export async function clearRateLimit(): Promise<void> {
  await getRateLimitStore().clear();
}

export async function destroyRateLimit(): Promise<void> {
  await getRateLimitStore().clear();
}

export type { RateLimitResult };
