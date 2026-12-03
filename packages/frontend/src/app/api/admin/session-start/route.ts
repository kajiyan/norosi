import { NextRequest, NextResponse } from 'next/server';
import { createPublicClient, http } from 'viem';
import { polygonAmoyChain } from '@/lib/chain/chainUtils';
import { CutoffRevisionConflictError, setNftMapCutoff } from '@/lib/dynamodb/configStore';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';
import { isStagingAdminRequestAllowed } from '@/lib/security/stagingGuard.server';

// aws-sdk + viem need the Node runtime; a state-changing POST must never be cached.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
/** Fixed (non-secret) CSRF marker — a cross-origin simple form POST can't set a custom header. */
const CSRF_HEADER = 'x-norosi-admin-action';
const CSRF_VALUE = 'session-start';
const RPC_TIMEOUT_MS = 5_000;

// Issue #323 Phase 2: verify the RPC actually serves Amoy against a FIXED constant, NOT the
// env-derived NEXT_PUBLIC_CHAIN_ID. If the stg config ever drifted (e.g. to Polygon/Sepolia),
// an env-derived comparison would trust that chain's clock; a fixed 80002 keeps the cutoff
// bound to Amoy independently. Used for both the viem chain and the actual-chain comparison.
const SESSION_CHAIN_ID = polygonAmoyChain.id;

/**
 * AWS SDK service / throttling / network errors (and a missing table env) are
 * "unavailable, retry later" → 503. Anything else is an unexpected program error → 500.
 */
function isRetryableInfraError(error: unknown): boolean {
  if (error instanceof Error && error.message.includes('CONFIG_TABLE_NAME')) return true;
  const e = error as { name?: string; $fault?: string; $metadata?: { httpStatusCode?: number } };
  if (e.$fault === 'server') return true;
  if (typeof e.$metadata?.httpStatusCode === 'number' && e.$metadata.httpStatusCode >= 500) {
    return true;
  }
  const retryableNames = new Set([
    // throttling / transient service / network
    'ProvisionedThroughputExceededException',
    'ThrottlingException',
    'RequestLimitExceeded',
    'ServiceUnavailable',
    'InternalServerError',
    'TimeoutError',
    'NetworkingError',
    // deploy/config-level "config store unavailable" (table missing, IAM, credentials). These
    // are $fault:'client' / 4xx so they'd otherwise fall through to 500 — but the plan/runbook
    // contract is "config store unavailable → 503" (actionable: fix + retry).
    'ResourceNotFoundException',
    'AccessDeniedException',
    'UnrecognizedClientException',
    'ExpiredTokenException',
    'CredentialsProviderError',
  ]);
  return !!e.name && retryableNames.has(e.name);
}

/**
 * POST /api/admin/session-start — Issue #323 Phase 2.
 *
 * STAGING-ONLY. Sets the global NFT-map cutoff to "now" so the venue map/AR only show
 * NFTs minted from this session onward. Hard-disabled on production (404).
 *
 * The cutoff is derived from the **Amoy chain clock** (latest block timestamp + 1), NOT
 * the Lambda wall clock: subgraph `createdAt` is a block timestamp, so a wall-clock cutoff
 * could permanently exclude a post-session mint whose block timestamp is lower. The RPC's
 * real chain id is verified before its time is trusted.
 *
 * Idempotency: requires `{ expectedRevision }` in the body and does a conditional write, so
 * a lost-response re-POST (or a concurrent operator) is a 409, never a double-advance.
 */
export async function POST(request: NextRequest) {
  // ① Guard: production / Function-URL bypass / missing-or-wrong Basic Authorization → 404.
  if (!isStagingAdminRequestAllowed(request.headers.get('authorization'))) {
    return new NextResponse(null, { status: 404, headers: NO_STORE });
  }

  // ② CSRF fixed-header check.
  if (request.headers.get(CSRF_HEADER) !== CSRF_VALUE) {
    return NextResponse.json(
      { error: `Missing or invalid ${CSRF_HEADER} header` },
      { status: 400, headers: NO_STORE },
    );
  }

  // ③ Rate limit.
  const requestId = crypto.randomUUID();
  const clientId = getClientId(request);
  const rateLimit = await checkRateLimitPolicy('ADMIN_SESSION_START_IP', clientId);
  const blocked = rateLimitErrorResponse(rateLimit, {
    requestId,
    message429: 'Rate limit exceeded. Try again later.',
  });
  if (blocked) return blocked;

  // ④ Parse + validate expectedRevision (required, non-negative safe integer).
  let expectedRevision: unknown;
  try {
    const body = (await request.json()) as { expectedRevision?: unknown };
    expectedRevision = body.expectedRevision;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE });
  }
  if (
    typeof expectedRevision !== 'number' ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    return NextResponse.json(
      { error: 'expectedRevision must be a non-negative integer' },
      { status: 400, headers: NO_STORE },
    );
  }

  // ⑤ Derive cutoff from the chain clock; fail-closed (503, no write) on any RPC/chain issue.
  let cutoffEpochSec: number;
  try {
    const rpcUrl = process.env.RPC_URL;
    if (!rpcUrl) throw new Error('RPC_URL is not set');
    const client = createPublicClient({
      chain: polygonAmoyChain,
      transport: http(rpcUrl, { timeout: RPC_TIMEOUT_MS, retryCount: 0 }),
    });
    const actualChainId = await client.getChainId();
    if (actualChainId !== SESSION_CHAIN_ID) {
      throw new Error(`RPC chain mismatch: expected ${SESSION_CHAIN_ID}, got ${actualChainId}`);
    }
    const block = await client.getBlock({ blockTag: 'latest' });
    const candidate = Number(block.timestamp) + 1;
    if (!Number.isSafeInteger(candidate) || candidate <= 0) {
      throw new Error(`Invalid block timestamp: ${block.timestamp}`);
    }
    cutoffEpochSec = candidate;
  } catch (error) {
    console.error('[POST /api/admin/session-start] RPC/chain error:', error);
    return NextResponse.json(
      { error: 'Upstream RPC unavailable' },
      { status: 503, headers: NO_STORE },
    );
  }

  // ⑥ Conditional write (optimistic concurrency).
  try {
    const result = await setNftMapCutoff(cutoffEpochSec, expectedRevision);
    // Structured log (operator visibility). No IP / no credentials.
    console.log(
      JSON.stringify({
        evt: 'session-start',
        cutoffEpochSec: result.cutoffEpochSec,
        revision: result.revision,
        stage: process.env.STAGE ?? null,
      }),
    );
    return NextResponse.json(result, {
      headers: { ...NO_STORE, ...rateLimitSuccessHeaders(rateLimit) },
    });
  } catch (error) {
    if (error instanceof CutoffRevisionConflictError) {
      return NextResponse.json(
        { error: 'revision conflict; GET /api/config and retry with the current revision' },
        { status: 409, headers: NO_STORE },
      );
    }
    console.error('[POST /api/admin/session-start] Write error:', error);
    const status = isRetryableInfraError(error) ? 503 : 500;
    return NextResponse.json(
      { error: status === 503 ? 'Config store unavailable' : 'Internal server error' },
      { status, headers: NO_STORE },
    );
  }
}
