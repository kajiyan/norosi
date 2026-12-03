import { NextRequest, NextResponse } from 'next/server';
import { getNftMapCutoff } from '@/lib/dynamodb/configStore';
import { isStagingAdminRequestAllowed } from '@/lib/security/stagingGuard.server';

// aws-sdk needs the Node runtime; the cutoff must never be edge-cached (all devices
// read the live shared value, so a stale edge copy would break the "all devices agree"
// requirement).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
/** Constant "unset" reply — returned without touching DynamoDB on non-dev stages. */
const EMPTY = { cutoffEpochSec: 0, revision: 0, updatedAt: 0 } as const;

/**
 * GET /api/config — Issue #323 Phase 2.
 *
 * Serves the single global NFT-map session cutoff read by every participant device.
 *
 * - **Non-dev** (production, or any `STAGE !== 'dev'` incl. local where STAGE is unset):
 *   returns the constant `{0,0,0}` WITHOUT reading DynamoDB. Prod stays byte-equivalent
 *   (the client never fetches this on prod), and local dev is a cutoff no-op (all shown).
 * - **dev (staging)**: re-checks Basic Authorization INSIDE the Lambda. The OpenNext
 *   Function URL is public and bypasses the CloudFront Basic-auth edge, so relying on the
 *   edge alone would leave an unauthenticated, un-rate-limited strongly-consistent read
 *   that could push DynamoDB load and drive every device fail-closed. The browser attaches
 *   the cached Basic credential automatically to this same-origin GET, so real devices are
 *   transparent. No app-level IP rate limit (edge Basic gates it — avoids coupling the
 *   read to Upstash health or a shared same-NAT IP bucket during a mass venue reload).
 */
export async function GET(request: NextRequest) {
  if (process.env.STAGE !== 'dev') {
    return NextResponse.json(EMPTY, { headers: NO_STORE });
  }

  if (!isStagingAdminRequestAllowed(request.headers.get('authorization'))) {
    return new NextResponse(null, { status: 404, headers: NO_STORE });
  }

  try {
    const cutoff = await getNftMapCutoff();
    return NextResponse.json(cutoff, { headers: NO_STORE });
  } catch (error) {
    // fail-closed: env missing / malformed record / DynamoDB error → 503 (NOT 0). The
    // client keeps NFTs hidden and retries; it must never fall back to showing all.
    console.error('[GET /api/config] Error:', error);
    return NextResponse.json(
      { error: 'Config store unavailable' },
      { status: 503, headers: NO_STORE },
    );
  }
}
