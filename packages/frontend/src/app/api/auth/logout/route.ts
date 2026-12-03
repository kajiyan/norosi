import { NextRequest, NextResponse } from 'next/server';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';

// Cookie 削除ヘルパー — ログアウトはエラー時でも常に cookie を無効化する
function clearAuthCookie(response: NextResponse): void {
  response.cookies.set({
    name: 'norosi_auth',
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const requestId = crypto.randomUUID();

  try {
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('AUTH_LOGOUT_IP', clientId);

    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Too many requests. Please try again later.',
    });
    if (blocked) {
      // Rate limit 超過でも cookie は削除する（ログアウトは常に成功させる）
      clearAuthCookie(blocked);
      return blocked;
    }

    const response = NextResponse.json(
      { success: true },
      {
        headers: {
          'Cache-Control': 'no-store',
          ...rateLimitSuccessHeaders(rateLimit),
        },
      },
    );
    clearAuthCookie(response);
    return response;
  } catch (error) {
    console.error('Logout error:', error);

    const response = NextResponse.json(
      {
        error: 'LOGOUT_FAILED',
        message: 'Logout service error',
        timestamp: new Date().toISOString(),
      },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
    clearAuthCookie(response);
    return response;
  }
}
