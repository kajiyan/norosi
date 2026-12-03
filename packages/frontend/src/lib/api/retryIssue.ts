const DEFAULT_MAX_RETRY_AFTER_SECONDS = 60;
const DEFAULT_FALLBACK_RETRY_AFTER_SECONDS = 60;
const MAX_ERROR_CODE_LENGTH = 64;
const MAX_JSON_BODY_LENGTH = 16_384;

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export type ClientFailureIncident = {
  source: 'server-header' | 'server-body' | 'client';
  id: string;
};

type ClientFailureCommon = {
  status: number | null;
  errorCode: string | null;
  /**
   * Closed, caller-owned copy. A response body's message is never exposed.
   */
  message: string;
  incident: ClientFailureIncident;
};

export type RetryableHttpClientFailure = ClientFailureCommon & {
  status: 429 | 503;
  requiresManualRetry: true;
  retry: {
    afterSeconds: number;
    /**
     * The actual client gate. This deliberately ignores server clock skew.
     */
    retryAtClientMs: number;
    /**
     * Time shown to the user, based on the server Date header when available.
     */
    displayAtMs: number;
  };
};

export type NonRetryableClientFailure = ClientFailureCommon & {
  requiresManualRetry: false;
  retry: null;
};

/**
 * Serializable client-side failure state. `requiresManualRetry` is the
 * discriminant used by reducers and middleware; a body-provided error code can
 * never turn an arbitrary HTTP response into a retry gate.
 */
export type ClientFailure = RetryableHttpClientFailure | NonRetryableClientFailure;

export type ParseClientFailureOptions = {
  /**
   * Safe UI copy owned by the caller. Server-provided messages are ignored.
   */
  fallbackMessage: string;
  maxRetryAfterSeconds: number;
  fallbackRetryAfterSeconds: number;
  /**
   * Captured client receive time in epoch milliseconds. Primarily injectable
   * for deterministic tests; production callers normally omit it.
   */
  receivedAt?: number;
  /**
   * Optional UUID factory for deterministic tests.
   */
  createIncidentId?: () => string;
};

type ParsedBody = {
  retryAfter?: unknown;
  requestId?: unknown;
  timestamp?: unknown;
  error?: unknown;
};

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizedMaxRetryAfter(value: unknown): number {
  return isPositiveSafeInteger(value) ? value : DEFAULT_MAX_RETRY_AFTER_SECONDS;
}

function normalizedFallbackRetryAfter(value: unknown, max: number): number {
  if (isPositiveSafeInteger(value) && value <= max) return value;
  return Math.min(DEFAULT_FALLBACK_RETRY_AFTER_SECONDS, max);
}

function parseRetryAfterHeader(value: string | null, max: number): number | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;

  const parsed = Number(value);
  return isPositiveSafeInteger(parsed) && parsed <= max ? parsed : null;
}

function parseRetryAfterBody(value: unknown, max: number): number | null {
  return isPositiveSafeInteger(value) && value <= max ? value : null;
}

function normalizeUuidV4(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const normalized = value.trim().toLowerCase();
  return UUID_V4_PATTERN.test(normalized) ? normalized : null;
}

function uuidFromBytes(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function createFallbackUuidV4(): string {
  try {
    const randomUuid = globalThis.crypto?.randomUUID?.();
    const normalized = normalizeUuidV4(randomUuid);
    if (normalized !== null) return normalized;
  } catch {
    // Continue to getRandomValues / local fallback.
  }

  try {
    const bytes = new Uint8Array(16);
    globalThis.crypto?.getRandomValues?.(bytes);
    if (bytes.some((value) => value !== 0)) return uuidFromBytes(bytes);
  } catch {
    // Continue to the dependency-free fallback.
  }

  try {
    const bytes = new Uint8Array(16);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
    return uuidFromBytes(bytes);
  } catch {
    // Last-resort structurally valid UUID. Reaching this requires both browser
    // crypto and Math.random to be unavailable or throwing.
    return '00000000-0000-4000-8000-000000000000';
  }
}

/**
 * Exported for PR1B-2b: every producer of client-minted incident IDs must go
 * through this guard (crypto.randomUUID absent/throwing must never turn
 * failure handling itself into a failure).
 */
export function createClientIncidentId(factory?: () => string): string {
  if (factory !== undefined) {
    try {
      const injected = normalizeUuidV4(factory());
      if (injected !== null) return injected;
    } catch {
      // A diagnostic ID must not make failure handling fail.
    }
  }

  return createFallbackUuidV4();
}

function normalizeErrorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const normalized = value.trim().toUpperCase();
  if (
    normalized.length === 0 ||
    normalized.length > MAX_ERROR_CODE_LENGTH ||
    !ERROR_CODE_PATTERN.test(normalized)
  ) {
    return null;
  }

  return normalized;
}

function safeHeader(response: Response, name: string): string | null {
  try {
    return response.headers.get(name);
  } catch {
    return null;
  }
}

async function readJsonBodyOnce(response: Response): Promise<ParsedBody | null> {
  try {
    const rawBody = await response.text();
    if (rawBody.length === 0 || rawBody.length > MAX_JSON_BODY_LENGTH) return null;

    const parsed: unknown = JSON.parse(rawBody);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    return {
      retryAfter: record.retryAfter,
      requestId: record.requestId,
      timestamp: record.timestamp,
      error: record.error,
    };
  } catch {
    return null;
  }
}

function parseHttpDate(value: string | null): number | null {
  if (value === null) return null;

  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;

  // Date response headers use IMF-fixdate. Requiring the canonical rendering
  // prevents Date.parse's permissive handling of unrelated date-like strings.
  return new Date(parsed).toUTCString() === value ? parsed : null;
}

function parseClosedIsoTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;

  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;

  try {
    return new Date(parsed).toISOString() === value ? parsed : null;
  } catch {
    return null;
  }
}

function normalizedReceivedAt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : Date.now();
}

function addRetryDelay(baseMs: number, afterSeconds: number): number {
  const result = baseMs + afterSeconds * 1_000;
  // Overflow must never collapse the gate back to "now". Clamping to the
  // largest serializable safe integer keeps this corrupt-config edge
  // fail-closed.
  return Number.isSafeInteger(result) ? result : Number.MAX_SAFE_INTEGER;
}

/**
 * Parse one failed HTTP response into the closed client failure contract.
 *
 * The response body is consumed exactly once and is treated only as a source
 * for individually validated scalar fields. Invalid JSON, a throwing body
 * reader, malformed headers, and an unavailable UUID API are all non-throwing.
 */
export async function parseClientFailure(
  response: Response,
  options: ParseClientFailureOptions,
): Promise<ClientFailure> {
  // Capture before awaiting the body so slow parsing cannot extend the gate.
  const receivedAt = normalizedReceivedAt(options.receivedAt);
  const body = await readJsonBodyOnce(response);
  const headerIncidentId = normalizeUuidV4(safeHeader(response, 'X-Request-Id'));
  const bodyIncidentId = normalizeUuidV4(body?.requestId);
  const incident: ClientFailureIncident =
    headerIncidentId !== null
      ? { source: 'server-header', id: headerIncidentId }
      : bodyIncidentId !== null
        ? { source: 'server-body', id: bodyIncidentId }
        : { source: 'client', id: createClientIncidentId(options.createIncidentId) };
  const errorCode = normalizeErrorCode(body?.error);
  const status = response.status;

  if (status !== 429 && status !== 503) {
    return {
      status,
      errorCode,
      message: options.fallbackMessage,
      incident,
      requiresManualRetry: false,
      retry: null,
    };
  }

  const maxRetryAfter = normalizedMaxRetryAfter(options.maxRetryAfterSeconds);
  const fallbackRetryAfter = normalizedFallbackRetryAfter(
    options.fallbackRetryAfterSeconds,
    maxRetryAfter,
  );
  const afterSeconds =
    parseRetryAfterHeader(safeHeader(response, 'Retry-After'), maxRetryAfter) ??
    parseRetryAfterBody(body?.retryAfter, maxRetryAfter) ??
    fallbackRetryAfter;
  const displayBase =
    parseHttpDate(safeHeader(response, 'Date')) ??
    parseClosedIsoTimestamp(body?.timestamp) ??
    receivedAt;

  return {
    status,
    errorCode,
    message: options.fallbackMessage,
    incident,
    requiresManualRetry: true,
    retry: {
      afterSeconds,
      retryAtClientMs: addRetryDelay(receivedAt, afterSeconds),
      displayAtMs: addRetryDelay(displayBase, afterSeconds),
    },
  };
}

/**
 * Network failures do not create a manual retry gate by themselves. Reducers
 * may retain a gate that was established by an earlier 429/503 response.
 */
export function createNetworkFailure(
  fallbackMessage: string,
  options: Pick<ParseClientFailureOptions, 'createIncidentId'> = {},
): ClientFailure {
  return {
    status: null,
    errorCode: null,
    message: fallbackMessage,
    incident: {
      source: 'client',
      id: createClientIncidentId(options.createIncidentId),
    },
    requiresManualRetry: false,
    retry: null,
  };
}
