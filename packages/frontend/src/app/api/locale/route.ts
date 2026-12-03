import { NextRequest, NextResponse } from 'next/server';
import { LOCALE_COOKIE, locales, type Locale } from '@/i18n/config';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * POST /api/locale — saves the language picked with the language switch (Information
 * dialog, /privacy) in the `norosi_locale` cookie for one year. Body: {"locale":"ja"|"en"}.
 *
 * JSON only: another site cannot send application/json without a CORS preflight, and
 * NOROSI sends no CORS headers, so only its own pages can set the cookie. HttpOnly: no
 * script reads it; at switch-on the proxy will. The privacy policy (Cookies and
 * analytics) describes this cookie.
 */
export async function POST(request: NextRequest) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    return new NextResponse(null, { status: 415, headers: NO_STORE });
  }

  let locale: unknown;
  try {
    ({ locale } = await request.json());
  } catch {
    // Malformed JSON, or null.
  }
  if (!locales.includes(locale as Locale)) {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }

  return new NextResponse(null, {
    status: 204,
    headers: {
      ...NO_STORE,
      'Set-Cookie': `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly; Secure`,
    },
  });
}
