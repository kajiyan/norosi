import { NextRequest, NextResponse } from 'next/server';
import {
  generateOgImage,
  OgTokenNotFoundError,
  OgTransientError,
} from '@/lib/og/generate-og-image';
import { getCachedImage, putCachedImage, isS3Enabled } from '@/lib/og/s3-cache';
import { isValidEncodedTokenId, MAX_TOKEN_ID_DIGITS } from '@/lib/validation/encodedTokenId';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse } from '@/lib/rateLimit/response';

// Native deps (resvg-js binding, AWS SDK, viem http) require the Node.js runtime.
export const runtime = 'nodejs';

// Two-tier per-IP rate limit (Issue #178). The overall limit guards the cheap
// path (S3 GET + validation) against floods; the stricter generation limit only
// gates cache misses — the expensive RPC + render + S3-write path, and the
// chokepoint an attacker hits by spraying unique token ids (which the CDN
// cannot absorb because every unique id is a cache miss).

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ tokenId: string }> },
) {
  const requestId = crypto.randomUUID();
  const clientId = getClientId(request);

  // Tier 1: overall per-IP limit (all requests, including cache hits / 400s).
  const overall = await checkRateLimitPolicy('OG_OVERALL_IP', clientId);
  const overallBlocked = rateLimitErrorResponse(overall, {
    requestId,
    message429: 'Too many OG image requests. Please try again later.',
  });
  if (overallBlocked) return overallBlocked;

  const { tokenId } = await params;

  // Bound the digit length before any `BigInt` parse, then structurally
  // validate before any RPC read: `isValidEncodedTokenId` rejects ids
  // `encodeTokenId` cannot produce (bad quadrant / out-of-range lat·lon /
  // sign-bit with zero magnitude) so they never reach a contract read.
  if (!/^\d+$/.test(tokenId)) {
    return NextResponse.json({ error: 'Invalid tokenId' }, { status: 400 });
  }
  if (tokenId.length > MAX_TOKEN_ID_DIGITS || !isValidEncodedTokenId(tokenId)) {
    return NextResponse.json({ error: 'Invalid tokenId' }, { status: 400 });
  }

  // Canonicalize so leading-zero variants (00123 vs 123) collapse onto one S3
  // object and one generation instead of each forcing a fresh cache miss.
  const canonicalTokenId = BigInt(tokenId).toString();

  try {
    // Check S3 cache first.
    if (isS3Enabled()) {
      const cached = await getCachedImage(canonicalTokenId);
      if (cached) {
        return new NextResponse(new Uint8Array(cached), {
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
    }

    // Tier 2: generation limit (cache miss only — the RPC + render + S3 write).
    const generation = await checkRateLimitPolicy('OG_GENERATION_IP', clientId);
    const generationBlocked = rateLimitErrorResponse(generation, {
      requestId,
      message429: 'Too many OG image generations. Please try again later.',
    });
    if (generationBlocked) return generationBlocked;

    // Generate OG image from on-chain SVG.
    const png = await generateOgImage(canonicalTokenId);

    // Cache to S3 (fire-and-forget).
    if (isS3Enabled()) {
      putCachedImage(canonicalTokenId, png);
    }

    return new NextResponse(new Uint8Array(png), {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': isS3Enabled()
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600',
      },
    });
  } catch (error) {
    // Nonexistent token → cacheable 404 so repeated probes for the same id are
    // absorbed by the CDN; the short TTL lets a later mint surface the real
    // image once the negative entry expires.
    if (error instanceof OgTokenNotFoundError) {
      return NextResponse.json(
        { error: 'Token not found' },
        { status: 404, headers: { 'Cache-Control': 'public, max-age=600, s-maxage=600' } },
      );
    }
    // Transient RPC/network failure → uncacheable 503 with Retry-After.
    // Log only a fixed message + error classification: the tokenId reversibly
    // encodes exact coordinates, and a full Error object can carry raw URLs /
    // messages — neither belongs in server application logs (Issue #156 PR-A).
    if (error instanceof OgTransientError) {
      console.error(
        'OG image generation transient failure:',
        error instanceof Error ? error.name : 'UnknownError',
      );
      return NextResponse.json(
        { error: 'Service temporarily unavailable' },
        { status: 503, headers: { ...NO_STORE, 'Retry-After': '60' } },
      );
    }
    console.error(
      'OG image generation failed:',
      error instanceof Error ? error.name : 'UnknownError',
    );
    return NextResponse.json(
      { error: 'Failed to generate image' },
      { status: 500, headers: NO_STORE },
    );
  }
}
