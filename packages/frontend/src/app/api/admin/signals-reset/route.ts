import { NextRequest, NextResponse } from 'next/server';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';
import { isStagingAdminRequestAllowed } from '@/lib/security/stagingGuard.server';
import { deleteAllSignals } from '@/lib/dynamodb/signalAdminStore';

// aws-sdk + node:crypto need the Node runtime (never Edge); a destructive POST must
// never be cached/prefetched.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
/** Shared budget for the WHOLE request (guard + rate-limit + wipe), well under the ~20s Lambda wall. */
const OP_BUDGET_MS = 10_000;
/** Fixed (non-secret) CSRF marker: a cross-origin simple form POST can't set a custom header. */
const CSRF_HEADER = 'x-norosi-admin-action';
const CSRF_VALUE = 'signals-reset';

/**
 * POST /api/admin/signals-reset — Issue #323 Phase 1.
 *
 * STAGING-ONLY wipe of all ephemeral signals from DynamoDB (session reset between
 * experiments). Hard-disabled on production. Idempotent: re-run until `done:true`.
 */
export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  // ① Guard first: production / Function-URL bypass / missing-or-wrong Basic
  //    Authorization → 404 with zero side effects (no DynamoDB, no rate-limit store).
  if (!isStagingAdminRequestAllowed(request.headers.get('authorization'))) {
    return new NextResponse(null, { status: 404, headers: NO_STORE });
  }

  // ② CSRF fixed-header check (after auth, before any store call). Blocks cross-origin
  //    form POSTs / naive fetches that could ride a browser's cached Basic credentials.
  if (request.headers.get(CSRF_HEADER) !== CSRF_VALUE) {
    return NextResponse.json(
      { error: `Missing or invalid ${CSRF_HEADER} header` },
      { status: 400, headers: NO_STORE },
    );
  }

  // ③ Rate limit (bounds rapid re-runs).
  const requestId = crypto.randomUUID();
  const clientId = getClientId(request);
  const rateLimit = await checkRateLimitPolicy('ADMIN_SIGNALS_RESET_IP', clientId);
  const blocked = rateLimitErrorResponse(rateLimit, {
    requestId,
    message429: 'Rate limit exceeded. Try again later.',
  });
  if (blocked) return blocked;

  // ④ Wipe within the remaining shared budget (subtract time already spent so the
  //    whole request stays under the Lambda wall). done:false → the caller re-runs.
  try {
    const { deleted, done, scannedPages } = await deleteAllSignals({
      budgetMs: Math.max(0, startedAt + OP_BUDGET_MS - Date.now()),
    });
    // Structured log (operator visibility). No IP / no credentials.
    console.log(
      JSON.stringify({
        evt: 'signals-reset',
        deleted,
        done,
        scannedPages,
        durationMs: Date.now() - startedAt,
        stage: process.env.STAGE ?? null,
      }),
    );
    return NextResponse.json(
      { deleted, done },
      { headers: { ...NO_STORE, ...rateLimitSuccessHeaders(rateLimit) } },
    );
  } catch (error) {
    console.error('[POST /api/admin/signals-reset] Error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: NO_STORE },
    );
  }
}
