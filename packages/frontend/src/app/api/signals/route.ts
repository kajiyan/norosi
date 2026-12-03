import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { latLngToCell, isValidCell } from 'h3-js';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import {
  rateLimitErrorResponse,
  rateLimitSuccessHeaders,
  type RateLimitSuccessHeaders,
} from '@/lib/rateLimit/response';
import { haversineDistance } from '@/utils/gpsUtils';
import { MAX_RELAY_DISTANCE_M } from '@/utils/norosiObservation';
import { graphBytesHexToTokenId } from '@/utils/tokenId';
import { decodeTokenIdCoordinates } from '@/lib/validation/encodedTokenId';
import {
  createSignalIdempotently,
  findIdempotentSignal,
  querySignalsByH3R8,
  querySignalsByH3R6,
  getSignal,
  ExpiredParentError,
  SignalIdempotencyConflictError,
  SignalIdempotencyResultGoneError,
} from '@/lib/dynamodb/signalStore';

const MAX_MESSAGE_LENGTH = 54;
const MAX_PARENT_ID_LENGTH = 256;
const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type SignalResponseExtraHeaders = {
  'Idempotency-Replayed'?: 'true';
};

function hashSignalValue(domain: 'key' | 'payload', value: string): string {
  return createHash('sha256')
    .update(`norosi:signal-idempotency:${domain}:v1\0`, 'utf8')
    .update(value, 'utf8')
    .digest('hex');
}

function postJson(
  body: unknown,
  status: number,
  requestId: string,
  rateLimitHeaders?: RateLimitSuccessHeaders,
  extraHeaders?: SignalResponseExtraHeaders,
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      ...(extraHeaders ?? {}),
      ...NO_STORE,
      'X-Request-Id': requestId,
      ...(rateLimitHeaders ?? {}),
    },
  });
}

/**
 * POST /api/signals — Create a new ephemeral signal
 *
 * Error bodies carry a machine-readable `code` next to the English `error`/`message` (#50
 * PR9b); the app shows its own copy per code (list in docs/i18n.md). The shared rate-limit
 * 429/503 bodies are unchanged: their `error` is already a code and the app shows no prose.
 */
export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID();
  let successRateLimitHeaders: RateLimitSuccessHeaders | undefined;

  try {
    // Rate limiting deliberately precedes every idempotency lookup: a caller
    // cannot use a repeated key as a free read/flood path.
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('SIGNAL_CREATE_IP', clientId);
    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Rate limit exceeded. Try again later.',
    });
    if (blocked) return blocked;
    successRateLimitHeaders = rateLimitSuccessHeaders(rateLimit);

    const idempotencyKey = request.headers.get('Idempotency-Key');
    if (!idempotencyKey || !UUID_V4.test(idempotencyKey)) {
      return postJson(
        {
          error: 'INVALID_IDEMPOTENCY_KEY',
          message: 'A valid UUID v4 Idempotency-Key header is required',
          code: 'INVALID_IDEMPOTENCY_KEY',
          requestId,
        },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }

    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      return postJson(
        { error: 'Invalid JSON body', code: 'INVALID_REQUEST', requestId },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }
    if (parsedBody === null || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      return postJson(
        { error: 'JSON body must be an object', code: 'INVALID_REQUEST', requestId },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }
    const body = parsedBody as Record<string, unknown>;

    const { latitude, longitude, message, parentId, parentType, parentH3r8 } = body;

    // Validate coordinates (reject NaN/Infinity)
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return postJson(
        { error: 'Invalid coordinates', code: 'INVALID_REQUEST', requestId },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }

    // Validate and sanitize message
    if (typeof message !== 'string' || message.length < 1 || message.length > MAX_MESSAGE_LENGTH) {
      return postJson(
        {
          error: `Message must be 1-${MAX_MESSAGE_LENGTH} characters`,
          code: 'INVALID_REQUEST',
          requestId,
        },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }
    // Strip control characters and bidi overrides
    const sanitizedMessage = message
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .trim();
    if (sanitizedMessage.length < 1) {
      return postJson(
        { error: 'Message cannot be empty after sanitization', code: 'EMPTY_MESSAGE', requestId },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }

    // Validate the request-level parent reference before hashing. A signal
    // parent's existence, expiry and distance are mutable checks and
    // intentionally happen only on an idempotency miss.
    const hasParentId = parentId !== undefined && parentId !== null;
    const hasParentType = parentType !== undefined && parentType !== null;
    if (hasParentId !== hasParentType) {
      return postJson(
        {
          error: 'parentId and parentType must be provided together',
          code: 'INVALID_REQUEST',
          requestId,
        },
        400,
        requestId,
        successRateLimitHeaders,
      );
    }

    let normalizedParentId: string | undefined;
    let normalizedParentType: 'nft' | 'signal' | undefined;
    let normalizedParentH3r8: string | undefined;
    if (hasParentId && hasParentType) {
      if (
        typeof parentId !== 'string' ||
        parentId.length < 1 ||
        parentId.length > MAX_PARENT_ID_LENGTH
      ) {
        return postJson(
          { error: 'parentId must be a non-empty string', code: 'INVALID_REQUEST', requestId },
          400,
          requestId,
          successRateLimitHeaders,
        );
      }
      if (parentType !== 'nft' && parentType !== 'signal') {
        return postJson(
          { error: 'parentType must be "nft" or "signal"', code: 'INVALID_REQUEST', requestId },
          400,
          requestId,
          successRateLimitHeaders,
        );
      }
      normalizedParentId = parentId;
      normalizedParentType = parentType;

      // An NFT parent's position is encoded in its id (the subgraph's
      // little-endian Bytes of the tokenId), so its distance cap is a pure
      // request check, unlike a signal parent's (looked up below).
      if (parentType === 'nft') {
        const tokenId = graphBytesHexToTokenId(parentId);
        const parentCoords = tokenId ? decodeTokenIdCoordinates(tokenId) : null;
        if (!parentCoords) {
          return postJson(
            { error: 'parentId must be a NOROSI token id', code: 'INVALID_REQUEST', requestId },
            400,
            requestId,
            successRateLimitHeaders,
          );
        }
        // `!(d <= max)` fails closed: a NaN distance is rejected, not waved through.
        if (!(haversineDistance({ latitude, longitude }, parentCoords) <= MAX_RELAY_DISTANCE_M)) {
          return postJson(
            { error: 'Parent NFT is too far away', code: 'PARENT_TOO_FAR', requestId },
            400,
            requestId,
            successRateLimitHeaders,
          );
        }
      }

      if (parentType === 'signal') {
        if (!parentH3r8 || typeof parentH3r8 !== 'string' || !isValidCell(parentH3r8)) {
          return postJson(
            {
              error: 'Valid parentH3r8 is required when chaining to a signal',
              code: 'INVALID_REQUEST',
              requestId,
            },
            400,
            requestId,
            successRateLimitHeaders,
          );
        }
        normalizedParentH3r8 = parentH3r8;
      }
    }

    // Canonicalize only stable request values. Derived H3 values remain outside
    // the fingerprint so a library upgrade cannot turn the same request into a
    // false conflict while its 24-hour marker is still live.
    const canonicalPayload = JSON.stringify([
      1,
      latitude,
      longitude,
      message,
      normalizedParentId ?? null,
      normalizedParentType ?? null,
      normalizedParentH3r8 ?? null,
    ]);
    const keyDigest = hashSignalValue('key', idempotencyKey.toLowerCase());
    const payloadHash = hashSignalValue('payload', canonicalPayload);

    const priorSignal = await findIdempotentSignal(keyDigest, payloadHash);
    if (priorSignal) {
      return postJson(priorSignal, 201, requestId, successRateLimitHeaders, {
        'Idempotency-Replayed': 'true',
      });
    }

    // Derived values are needed only for a new Signal, after replay resolution.
    const h3r6 = latLngToCell(latitude, longitude, 6);
    const h3r8 = latLngToCell(latitude, longitude, 8);
    const h3r10 = latLngToCell(latitude, longitude, 10);
    const h3r12 = latLngToCell(latitude, longitude, 12);

    let quadrant = 0;
    if (latitude < 0 && longitude >= 0) quadrant = 1;
    else if (latitude >= 0 && longitude < 0) quadrant = 2;
    else if (latitude < 0 && longitude < 0) quadrant = 3;

    const latitudeScaled = Math.round(latitude * 1e6);
    const longitudeScaled = Math.round(longitude * 1e6);

    // Mutable parent checks occur only after an idempotency miss. A successful
    // retry must remain replayable even if its parent later expires.
    let parentSignalData: import('@/types').Signal | null = null;
    if (normalizedParentId && normalizedParentType === 'signal' && normalizedParentH3r8) {
      parentSignalData = await getSignal(normalizedParentH3r8, normalizedParentId);
      if (!parentSignalData) {
        return postJson(
          { error: 'Parent signal not found or expired', code: 'PARENT_NOT_FOUND', requestId },
          404,
          requestId,
          successRateLimitHeaders,
        );
      }

      const parentLat = parentSignalData.latitude / 1e6;
      const parentLon = parentSignalData.longitude / 1e6;
      const distance = haversineDistance(
        { latitude, longitude },
        { latitude: parentLat, longitude: parentLon },
      );
      if (!(distance <= MAX_RELAY_DISTANCE_M)) {
        return postJson(
          { error: 'Parent signal is too far away', code: 'PARENT_TOO_FAR', requestId },
          400,
          requestId,
          successRateLimitHeaders,
        );
      }
    }

    // Determine rootId for cascading deletion.
    let rootId: string;
    let rootType: 'nft' | 'signal';
    if (normalizedParentId && normalizedParentType === 'signal' && parentSignalData) {
      rootId = parentSignalData.rootId;
      rootType = parentSignalData.rootType;
    } else if (normalizedParentId && normalizedParentType === 'nft') {
      rootId = normalizedParentId;
      rootType = 'nft';
    } else {
      rootId = ''; // self-root: resolved to the generated signalId in the store
      rootType = 'signal';
    }

    const result = await createSignalIdempotently(
      {
        latitude: latitudeScaled,
        longitude: longitudeScaled,
        quadrant,
        h3r6,
        h3r8,
        h3r10,
        h3r12,
        message: sanitizedMessage,
        parentId: normalizedParentId,
        parentType: normalizedParentType,
        rootId,
        rootType,
        // Cap a signal child at its parent's expiry.
        parentExpiresAt: parentSignalData?.expiresAt,
      },
      { keyDigest, payloadHash },
    );

    return postJson(
      result.signal,
      201,
      requestId,
      successRateLimitHeaders,
      result.replayed ? { 'Idempotency-Replayed': 'true' } : undefined,
    );
  } catch (error) {
    if (error instanceof ExpiredParentError) {
      return postJson(
        { error: 'Parent signal not found or expired', code: 'PARENT_NOT_FOUND', requestId },
        404,
        requestId,
        successRateLimitHeaders,
      );
    }
    if (error instanceof SignalIdempotencyConflictError) {
      return postJson(
        {
          error: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This retry key was already used for a different signal',
          code: 'IDEMPOTENCY_KEY_REUSED',
          requestId,
        },
        409,
        requestId,
        successRateLimitHeaders,
      );
    }
    if (error instanceof SignalIdempotencyResultGoneError) {
      return postJson(
        {
          error: 'IDEMPOTENCY_RESULT_GONE',
          message: 'The previous signal is no longer available. Start a new post.',
          code: 'IDEMPOTENCY_RESULT_GONE',
          requestId,
        },
        410,
        requestId,
        successRateLimitHeaders,
      );
    }

    // Never log the request body, coordinates, message, raw idempotency key, or
    // a raw Error object whose message could contain request data.
    console.error('[POST /api/signals] Error', {
      requestId,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return postJson(
      { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId },
      500,
      requestId,
      successRateLimitHeaders,
    );
  }
}

/**
 * GET /api/signals — Query signals by viewport (H3 cells)
 */
export async function GET(request: NextRequest) {
  const requestId = crypto.randomUUID();

  try {
    // Rate limiting for reads
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('SIGNAL_READ_IP', clientId);
    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Rate limit exceeded. Try again later.',
    });
    if (blocked) return blocked;

    const { searchParams } = new URL(request.url);
    const h3CellsParam = searchParams.get('h3Cells');
    const resolution = searchParams.get('resolution');

    if (resolution !== 'r6' && resolution !== 'r8' && resolution !== null) {
      return NextResponse.json(
        { error: 'resolution must be "r6" or "r8"' },
        { status: 400, headers: NO_STORE },
      );
    }

    if (!h3CellsParam) {
      return NextResponse.json(
        { error: 'h3Cells parameter is required' },
        { status: 400, headers: NO_STORE },
      );
    }

    const h3Cells = h3CellsParam.split(',').filter(Boolean);
    if (h3Cells.length === 0 || h3Cells.length > 50) {
      return NextResponse.json(
        { error: 'h3Cells must contain 1-50 cells' },
        { status: 400, headers: NO_STORE },
      );
    }

    // Validate all H3 cells
    if (h3Cells.some((cell) => !isValidCell(cell))) {
      return NextResponse.json(
        { error: 'Invalid H3 cell index' },
        { status: 400, headers: NO_STORE },
      );
    }

    const effectiveResolution = resolution || 'r8';
    let signals;
    if (effectiveResolution === 'r6') {
      signals = await querySignalsByH3R6(h3Cells);
    } else {
      signals = await querySignalsByH3R8(h3Cells);
    }

    return NextResponse.json(
      { signals },
      {
        headers: {
          ...NO_STORE,
          ...rateLimitSuccessHeaders(rateLimit),
        },
      },
    );
  } catch {
    console.error('[GET /api/signals] Request failed', {
      requestId,
      reason: 'unexpected_error',
    });
    return NextResponse.json(
      { error: 'Internal server error', requestId },
      { status: 500, headers: NO_STORE },
    );
  }
}
