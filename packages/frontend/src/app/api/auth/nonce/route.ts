import { NextRequest, NextResponse } from 'next/server';
import { generateNonce } from '@/lib/auth';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();

  try {
    // Rate limiting for nonce endpoint (10 req/min per IP)
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('AUTH_NONCE_IP', clientId);

    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Too many nonce requests. Please try again later.',
    });
    if (blocked) return blocked;

    const nonce = generateNonce();

    return NextResponse.json(
      {
        nonce,
        timestamp: new Date().toISOString(),
      },
      {
        headers: {
          'Cache-Control': 'no-store',
          ...rateLimitSuccessHeaders(rateLimit),
        },
      },
    );
  } catch (error) {
    console.error('Nonce generation error:', error);

    return NextResponse.json(
      {
        error: 'NONCE_GENERATION_FAILED',
        message: 'Failed to generate nonce',
        timestamp: new Date().toISOString(),
      },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }
}
