/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/locale/route';

const post = (body: string | undefined, contentType?: string) =>
  POST(
    new NextRequest('http://localhost/api/locale', {
      method: 'POST',
      headers: contentType ? { 'content-type': contentType } : {},
      body,
    }),
  );

describe('POST /api/locale', () => {
  it.each(['ja', 'en'])('{"locale":"%s"} → 204 and a one-year language cookie', async (locale) => {
    const res = await post(JSON.stringify({ locale }), 'application/json');
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toBe(
      `norosi_locale=${locale}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly; Secure`,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('accepts a charset parameter on the content type', async () => {
    const res = await post('{"locale":"ja"}', 'application/json; charset=utf-8');
    expect(res.status).toBe(204);
  });

  it.each([
    ['no content type', undefined, undefined],
    ['text/plain', '{"locale":"ja"}', 'text/plain'],
    ['a form', 'locale=ja', 'application/x-www-form-urlencoded'],
  ])('%s → 415, no cookie', async (_, body, contentType) => {
    const res = await post(body, contentType);
    expect(res.status).toBe(415);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['malformed JSON', '{"locale":'],
    ['an empty body', undefined],
    ['null', 'null'],
    ['a bare string', '"ja"'],
    ['an array', '["ja"]'],
    ['no locale', '{}'],
    ['an unknown locale', '{"locale":"fr"}'],
    ['an upper-case locale', '{"locale":"JA"}'],
    ['a non-string locale', '{"locale":["ja"]}'],
  ])('%s → 400, no cookie', async (_, body) => {
    const res = await post(body, 'application/json');
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
