import { NextRequest, NextResponse } from 'next/server';
import { SiweMessage } from 'siwe';
import { authenticateWallet, validateNonce, verifyNonce } from '@/lib/auth';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';

/** Wrap NextResponse.json so every response on this route is `Cache-Control: no-store`. */
function jsonNoStore(body: unknown, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(body, init);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/**
 * Error bodies carry a machine-readable `code` next to the English `error`/`message` (#50
 * PR9b); the app picks its toast copy by code (list in docs/i18n.md). The shared rate-limit
 * 429/503 bodies are unchanged: their `error` is already a code and the app shows no prose.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();

  try {
    // Layer 1: IP-based rate limiting (DDoS protection, generous limit)
    const clientId = getClientId(request);
    const ipRateLimit = await checkRateLimitPolicy('AUTH_VERIFY_IP', clientId);

    const ipBlocked = rateLimitErrorResponse(ipRateLimit, {
      requestId,
      message429: 'Too many requests from this IP. Please try again later.',
    });
    if (ipBlocked) return ipBlocked;

    // Parse the body in its OWN try: a malformed JSON body is a client error (400), and
    // Node's SyntaxError message embeds a fragment of the raw body — it must not reach the
    // outer catch (which would log it and return 500).
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Request body must be valid JSON',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }
    // `null`, arrays and primitives are all valid JSON but not a request object. Reject
    // them as 400 rather than destructuring — `const {…} = null` would throw a TypeError
    // and fall through to the outer catch as a 500.
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Request body must be a JSON object',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }
    const { address, signature, message } = body as {
      address?: unknown;
      signature?: unknown;
      message?: unknown;
    };

    // Validate required fields with max-length to prevent resource exhaustion
    if (!address || typeof address !== 'string' || address.length > 42) {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Valid wallet address required',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    if (!signature || typeof signature !== 'string' || signature.length > 200) {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Valid signature required',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    if (!message || typeof message !== 'string' || message.length > 2000) {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Valid message required',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    // Step 1a: PARSE the SIWE message. Only the parse is caught (→ 400) — a malformed
    // message is a client-input error. validateNonce is intentionally NOT inside this
    // try (see Step 1b): a config fault there must not be masked as a 400.
    let siweNonce: string;
    try {
      const siweMsg = new SiweMessage(message);
      siweNonce = siweMsg.nonce;
    } catch {
      return jsonNoStore(
        {
          error: 'VALIDATION_FAILED',
          message: 'Invalid SIWE message format',
          code: 'INVALID_REQUEST',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    // Step 1b: Validate the nonce structure + HMAC (without consuming; consumption
    // happens after signature verification so an attacker can't burn a victim's nonce
    // with a bad signature). A bad nonce is a 401, but a JWT_SECRET / config fault in
    // validateNonce THROWS and must propagate to the outer 500 handler — hence this
    // runs OUTSIDE the parse-catch above.
    const nonceCheck = validateNonce(siweNonce);
    if (!nonceCheck.valid) {
      return jsonNoStore(
        {
          error: 'NONCE_INVALID',
          message: nonceCheck.error || 'Invalid or expired nonce',
          code: nonceCheck.reason === 'expired' ? 'NONCE_EXPIRED' : 'NONCE_INVALID',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    // Step 2: Authenticate with SIWE (verify signature + domain binding)
    // In production, SIWE_ALLOWED_DOMAIN must be set — do not fall back to
    // the Host header, which is attacker-controlled.
    const expectedDomain =
      process.env.SIWE_ALLOWED_DOMAIN ||
      (process.env.NODE_ENV === 'production' ? '' : request.headers.get('host') || '');

    if (!expectedDomain) {
      console.error('SIWE_ALLOWED_DOMAIN is not configured');
      return jsonNoStore(
        {
          error: 'CONFIGURATION_ERROR',
          message: 'Authentication service is misconfigured',
          code: 'INTERNAL_ERROR',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 500 },
      );
    }

    const authResult = await authenticateWallet(address, signature, message, expectedDomain);

    if (!authResult.valid) {
      return jsonNoStore(
        {
          error: 'AUTHENTICATION_FAILED',
          message: authResult.error || 'Authentication failed',
          code: 'AUTHENTICATION_FAILED',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    // Step 3: Consume the nonce (mark as used) immediately after successful authentication
    // This prevents replay while not burning nonces on failed signature attempts.
    // Consumed BEFORE wallet rate limit so the nonce is burned even if rate-limited.
    const consumeResult = await verifyNonce(siweNonce);
    if (!consumeResult.valid) {
      // A shared-store outage is an INFRA fault affecting all clients at once — return a
      // 503 (fail-closed: still no auth) with Retry-After, not a 401 that would make every
      // device re-sign in a loop. A bad/replayed nonce stays a 401.
      if (consumeResult.reason === 'store_unavailable') {
        const retryAfterSeconds = 5;
        return jsonNoStore(
          {
            error: 'SERVICE_UNAVAILABLE',
            message: 'Authentication service is temporarily unavailable. Please try again shortly.',
            code: 'SERVICE_UNAVAILABLE',
            retryAfter: retryAfterSeconds,
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 503, headers: { 'Retry-After': String(retryAfterSeconds) } },
        );
      }
      return jsonNoStore(
        {
          error: 'NONCE_INVALID',
          message: consumeResult.error || 'Nonce already consumed',
          code: consumeResult.reason === 'expired' ? 'NONCE_EXPIRED' : 'NONCE_INVALID',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    // Layer 2: Wallet-based rate limiting (post-authentication, verified address)
    // Placed AFTER SIWE verification to prevent lockout attacks where an attacker
    // sends bogus requests with a victim's public address to exhaust the rate limit.
    // Only the real wallet owner can produce a valid ECDSA signature, so only
    // authenticated requests count against the limit.
    const walletRateLimit = await checkRateLimitPolicy('AUTH_VERIFY_WALLET', authResult.address);

    const walletBlocked = rateLimitErrorResponse(walletRateLimit, {
      requestId,
      message429: 'Too many authentication attempts for this wallet. Please try again later.',
    });
    if (walletBlocked) return walletBlocked;

    // Guard: token must exist after successful authentication
    if (!authResult.token) {
      console.error('authenticateWallet returned valid=true but no token');
      return jsonNoStore(
        {
          error: 'AUTHENTICATION_ERROR',
          message: 'Authentication service error',
          code: 'INTERNAL_ERROR',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 500 },
      );
    }

    // Expiry is the signed JWT `exp` surfaced by authenticateWallet (single source of
    // truth) — NO re-computed Date.now()+ttl fallback. A missing / non-finite / already
    // past value is an internal fault: return 500 and do NOT issue a cookie.
    const expiresAt = authResult.expiresAt;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      console.error('authenticateWallet returned an invalid expiresAt');
      return jsonNoStore(
        {
          error: 'AUTHENTICATION_ERROR',
          message: 'Authentication service error',
          code: 'INTERNAL_ERROR',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 500 },
      );
    }

    // Set JWT as httpOnly cookie instead of returning it in the response body. The cookie
    // maxAge is the JWT's REMAINING lifetime (expiresAt − now), not a fixed TTL: this is
    //   (a) derived from the JWT exp, so the cookie doesn't outlive the token by the
    //       already-elapsed nonce-consume + rate-limit delay, and
    //   (b) a RELATIVE Max-Age, so it is immune to client/WebView clock skew (unlike an
    //       absolute Expires, which some UAs evaluate against an unsynced device clock).
    const now = Date.now();
    const cookieMaxAgeSeconds = Math.max(1, Math.floor((expiresAt - now) / 1000));
    const response = jsonNoStore(
      {
        address: authResult.address,
        expiresAt,
        // serverTime lets the client skew-correct the expiry (mirrors /api/auth/status).
        serverTime: now,
        timestamp: new Date().toISOString(),
        requestId,
      },
      {
        headers: rateLimitSuccessHeaders(ipRateLimit, walletRateLimit),
      },
    );

    response.cookies.set({
      name: 'norosi_auth',
      value: authResult.token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      maxAge: cookieMaxAgeSeconds,
    });

    return response;
  } catch (error) {
    // Log ONLY closed fields — never the raw error, whose message can embed request-body
    // fragments (e.g. a rethrown SIWE/JSON error) or other caller input.
    console.error('Authentication error', {
      requestId,
      route: '/api/auth/verify',
      errorName: error instanceof Error ? error.name : 'unknown',
    });

    return jsonNoStore(
      {
        error: 'AUTHENTICATION_ERROR',
        message: 'Authentication service error',
        code: 'INTERNAL_ERROR',
        timestamp: new Date().toISOString(),
        requestId,
      },
      { status: 500 },
    );
  }
}
