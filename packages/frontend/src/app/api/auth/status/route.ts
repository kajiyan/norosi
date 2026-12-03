import { NextRequest, NextResponse } from 'next/server';
import { verifyJWT } from '@/lib/auth';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';

// Auth state must never be cached by the browser or a CDN — every response is no-store.
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * GET /api/auth/status — the authoritative session check (httpOnly cookie + JWT).
 *
 * Returns a CLOSED schema so the client can branch without inferring from missing
 * fields: `{ authenticated, address?, expiresAt?, serverTime, requestId, authReason? }`.
 * `expiresAt` and `serverTime` are epoch MILLIS (the client corrects clock skew from
 * `serverTime`). `authReason` is a closed enum for an unauthenticated result:
 *   - `no_session`  — no auth cookie present
 *   - `expired`     — JWT present but expired
 *   - `invalid`     — JWT present but malformed / bad signature
 * A rate-limited (429) or server-error (5xx) response is NOT "unauthenticated" — the
 * client treats those as temporarily-unavailable and must not drop a live session.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();

  try {
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('AUTH_STATUS_IP', clientId);

    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Too many requests. Please try again later.',
    });
    if (blocked) return blocked;

    const successHeaders = { ...NO_STORE, ...rateLimitSuccessHeaders(rateLimit) };
    const serverTime = Date.now();
    const token = request.cookies.get('norosi_auth')?.value;
    if (!token) {
      return NextResponse.json(
        { authenticated: false, authReason: 'no_session', serverTime, requestId },
        { headers: successHeaders },
      );
    }

    const result = await verifyJWT(token);
    if (result.valid) {
      return NextResponse.json(
        {
          authenticated: true,
          address: result.address,
          expiresAt: result.expiresAt,
          serverTime,
          requestId,
        },
        { headers: successHeaders },
      );
    }

    // verifyJWT's union guarantees `reason` here; a thrown config/internal fault
    // never reaches this branch — it propagates to the catch below as a 500.
    return NextResponse.json(
      {
        authenticated: false,
        authReason: result.reason,
        serverTime,
        requestId,
      },
      { headers: successHeaders },
    );
  } catch (error) {
    // Closed error shape — no jwt/cookie/address detail. 5xx is temporarily-unavailable,
    // not "unauthenticated": the client must hold an existing session, not clear it.
    console.error('Auth status error:', error);
    return NextResponse.json(
      {
        error: 'STATUS_CHECK_FAILED',
        message: 'Auth status check failed',
        timestamp: new Date().toISOString(),
        requestId,
      },
      { status: 500, headers: NO_STORE },
    );
  }
}
