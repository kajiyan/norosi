/**
 * `POST /api/csp-report` — destination for Content-Security-Policy violation
 * reports from the browser. Wired in by next.config.ts as both `report-uri`
 * (legacy) and `report-to` (modern Reporting API) targets for the global
 * `Content-Security-Policy-Report-Only` header.
 *
 * Phase 1 (Issue #137) responsibilities:
 *   1. Rate-limit per source IP (`100 req/min`) so a victim browser bursting
 *      under an XSS payload, or a malicious flood, cannot blow up Lambda spend.
 *   2. Reject obvious garbage (wrong content-type, oversized body, malformed
 *      JSON) before doing any work.
 *   3. Parse the legacy `{"csp-report": {...}}` envelope and the modern
 *      `[{"type": "csp-violation", "body": {...}}]` array into a normalised
 *      shape via `parseCspReport`.
 *   4. Emit one EMF metric per violation. Path / query / fragment / userinfo
 *      are projected out inside `emitCspViolation` so even a forgotten clamp
 *      at this layer cannot leak PII into CloudWatch.
 *   5. Return `204 No Content` (Reporting API spec — browser does not consume
 *      the body so do not waste bytes).
 *
 * `GET /api/csp-report` is exported so the framework returns a deterministic
 * `405 Method Not Allowed` with `Allow: POST` rather than defaulting to a
 * frame-by-frame error.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';
import { ErrorCode } from '@/lib/errors/SecureErrorHandler';
import { parseCspReport } from '@/lib/csp/cspReportSchema';
import { emitCspViolation } from '@/lib/observability/cspMetrics';

const NO_STORE_HEADER = { 'Cache-Control': 'no-store' } as const;

/** 64 KiB. The CSP spec puts no upper bound on report size, but real reports
 * are sub-KB. Cap before we let an attacker stream us into a memory blowup. */
const MAX_BODY_BYTES = 64 * 1024;

/** Bound the per-request fanout into the metric stream so a malicious modern
 * Reporting API batch cannot produce thousands of CloudWatch log lines from a
 * single POST. Real browsers batch a handful at most. */
const MAX_REPORTS_PER_BATCH = 20;

const ALLOWED_CONTENT_TYPES = new Set([
  'application/csp-report', // legacy `report-uri` deliveries
  'application/reports+json', // modern Reporting API deliveries
  'application/json', // some browsers still send this for `report-uri`
]);

interface ErrorBody {
  error: ErrorCode;
  message: string;
  timestamp: string;
  requestId: string;
}

function errorResponse(
  status: number,
  error: ErrorCode,
  message: string,
  requestId: string,
): NextResponse {
  const body: ErrorBody = {
    error,
    message,
    timestamp: new Date().toISOString(),
    requestId,
  };
  return NextResponse.json(body, { status, headers: NO_STORE_HEADER });
}

/**
 * Read at most `MAX_BODY_BYTES` of UTF-8 body from `request.body`. Returns
 * `null` if the body exceeds the cap (caller should reply 413). Streaming
 * means a multi-megabyte payload sent without a `Content-Length` header is
 * aborted at the byte cap rather than fully materialised in Lambda memory.
 */
async function readBoundedBody(req: NextRequest): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader is already released or the request was aborted; nothing to clean.
    }
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();

  // 1. Rate-limit. `checkRateLimit` returns `reason: 'store-unavailable'` when
  // Upstash is unreachable; `rateLimitErrorResponse` turns that into a 503 and
  // `reason: 'limit-exceeded'` into a 429. The common helper records route impact in
  // NOROSI/RateLimit; store outages also retain the NOROSI/SharedStore alarm.
  // Neither path is counted as a browser-reported CSP violation.
  const rl = await checkRateLimitPolicy('CSP_REPORT_IP', getClientId(request));
  const blocked = rateLimitErrorResponse(rl, {
    requestId,
    message429: 'Too many CSP reports. Please try again later.',
    message503: 'CSP report intake is temporarily unavailable. Please retry shortly.',
  });
  if (blocked) return blocked;

  // 2. Content-Type check. Strip parameters so `application/csp-report; charset=utf-8`
  // matches, but reject prefix variants (`application/csp-report-evil`).
  const ctRaw = request.headers.get('content-type') ?? '';
  const ct = ctRaw.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_CONTENT_TYPES.has(ct)) {
    return errorResponse(415, ErrorCode.VALIDATION_FAILED, 'Unsupported content-type', requestId);
  }

  // 3. Content-Length pre-check — defence in depth. Streaming reader will
  // still abort if the actual body exceeds the cap.
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return errorResponse(413, ErrorCode.VALIDATION_FAILED, 'Report too large', requestId);
  }

  // 4. Streaming body read.
  const text = await readBoundedBody(request);
  if (text === null) {
    return errorResponse(413, ErrorCode.VALIDATION_FAILED, 'Report too large', requestId);
  }

  // 5. Parse + emit. Empty body or unrecognised shape produces zero metrics
  // and still returns 204 — CSP report POSTs should never feel like failed
  // calls from the browser side.
  let raw: unknown;
  try {
    raw = text === '' ? null : JSON.parse(text);
  } catch {
    return errorResponse(400, ErrorCode.VALIDATION_FAILED, 'Malformed JSON', requestId);
  }

  const reports = parseCspReport(raw).slice(0, MAX_REPORTS_PER_BATCH);
  for (const r of reports) {
    emitCspViolation({
      mode: r.disposition,
      directive: r.effectiveDirective,
      blockedUri: r.blockedUri,
    });
  }

  return new NextResponse(null, {
    status: 204,
    headers: { ...NO_STORE_HEADER, ...rateLimitSuccessHeaders(rl) },
  });
}

export async function GET(): Promise<NextResponse> {
  return new NextResponse(null, {
    status: 405,
    headers: { Allow: 'POST', 'Cache-Control': 'no-store' },
  });
}
