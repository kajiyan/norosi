/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import proxy, { detectLocale, firstLanguage } from '../proxy';

/** A page load typed into the address bar (or opened from another site). */
const PAGE_LOAD = { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

function request(path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new NextRequest(`https://norosi.xyz${path}`, { method, headers });
}

describe('firstLanguage', () => {
  it.each([
    ['ja,en-US;q=0.9,en;q=0.8', 'ja'],
    ['en-US,en;q=0.9,ja;q=0.8', 'en-us'],
    ['ja;q=0.5, en;q=0.9', 'en'],
    ['en;q=0.8, ja', 'ja'],
    ['zh-CN', 'zh-cn'],
    ['*', null],
    ['', null],
  ])('%s → %s', (header, expected) => {
    expect(firstLanguage(header)).toBe(expected);
  });

  it('no header → null', () => {
    expect(firstLanguage(null)).toBeNull();
  });
});

describe('detectLocale (Japanese is the default)', () => {
  it.each([
    ['a Japanese browser', { 'accept-language': 'ja,en;q=0.8' }, 'ja'],
    ['ja-JP', { 'accept-language': 'ja-JP' }, 'ja'],
    ['no Accept-Language', {}, 'ja'],
    ['an English browser', { 'accept-language': 'en-US,en;q=0.9' }, 'en'],
    ['Chinese', { 'accept-language': 'zh-CN,zh;q=0.9' }, 'en'],
    ['Korean', { 'accept-language': 'ko-KR' }, 'en'],
    ['Japanese ranked below English by q', { 'accept-language': 'ja;q=0.5,en;q=0.9' }, 'en'],
    ['from another site', { 'sec-fetch-site': 'cross-site', 'accept-language': 'en' }, 'en'],
  ] as const)('an outside page load from %s → %s', (_, headers, expected) => {
    expect(detectLocale(request('/', { ...PAGE_LOAD, ...headers }))).toBe(expected);
  });

  it('the saved choice wins over the browser language', () => {
    const en = request('/collection', {
      ...PAGE_LOAD,
      'accept-language': 'ja',
      cookie: 'norosi_locale=en',
    });
    const ja = request('/', { ...PAGE_LOAD, 'accept-language': 'en', cookie: 'norosi_locale=ja' });
    expect(detectLocale(en)).toBe('en');
    expect(detectLocale(ja)).toBe('ja');
  });

  it('ignores a cookie value it does not know', () => {
    const fr = request('/', { ...PAGE_LOAD, 'accept-language': 'ja', cookie: 'norosi_locale=fr' });
    expect(detectLocale(fr)).toBe('ja');
  });

  it.each([
    ['/en/… names its language', '/en/privacy', { 'accept-language': 'ja' }],
    ['/en with a ja cookie', '/en', { cookie: 'norosi_locale=ja' }],
    ['/ja/… (redirected to the unprefixed URL by next-intl)', '/ja/privacy', {}],
  ])('keeps the URL language: %s', (_, path, headers) => {
    expect(detectLocale(request(path, { ...PAGE_LOAD, ...headers }))).toBeNull();
  });

  it.each([
    ['an in-app navigation', { 'sec-fetch-site': 'same-origin' }],
    ['a same-site navigation', { 'sec-fetch-site': 'same-site' }],
    [
      'an RSC fetch (same-origin fetch())',
      { rsc: '1', 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin' },
    ],
    [
      'a router prefetch',
      { 'next-router-prefetch': '1', 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin' },
    ],
    ['a speculative prefetch', { 'sec-purpose': 'prefetch;prerender' }],
    ['an image', { 'sec-fetch-dest': 'image' }],
    ['a fetch()', { 'sec-fetch-dest': 'empty' }],
    ['Googlebot', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' }],
    ['a link preview', { 'user-agent': 'facebookexternalhit/1.1' }],
  ])('does not detect for %s', (_, headers) => {
    const req = request('/', { ...PAGE_LOAD, 'accept-language': 'en', ...headers });
    expect(detectLocale(req)).toBeNull();
  });

  it('does not detect for a POST', () => {
    const req = request('/', { ...PAGE_LOAD, 'accept-language': 'en' }, 'POST');
    expect(detectLocale(req)).toBeNull();
  });

  describe('without Fetch Metadata (older browsers, curl)', () => {
    it('detects an HTML page load with no Referer or one from another site', () => {
      const html = { accept: 'text/html,*/*', 'accept-language': 'en' };
      expect(detectLocale(request('/', html))).toBe('en');
      expect(detectLocale(request('/', { ...html, referer: 'https://example.com/' }))).toBe('en');
    });

    it('keeps the URL for an in-app link (same-host Referer) and for Accept: */*', () => {
      const same = { accept: 'text/html', 'accept-language': 'en', referer: 'https://norosi.xyz/' };
      expect(detectLocale(request('/', same))).toBeNull();
      expect(detectLocale(request('/', { accept: '*/*', 'accept-language': 'en' }))).toBeNull();
    });
  });
});

describe('proxy', () => {
  it('sends an English visitor to /en, query kept, never cached', async () => {
    const res = await proxy(
      request('/collection/0xAbC?foo=1', { ...PAGE_LOAD, 'accept-language': 'en-US' }),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://norosi.xyz/en/collection/0xAbC?foo=1');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('sends the English home to /en', async () => {
    const res = await proxy(request('/', { ...PAGE_LOAD, 'accept-language': 'en' }));
    expect(res.headers.get('location')).toBe('https://norosi.xyz/en');
  });

  it('serves a Japanese visitor the unprefixed URL', async () => {
    const res = await proxy(request('/privacy', { ...PAGE_LOAD, 'accept-language': 'ja' }));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('redirects /ja/… to the unprefixed URL, not to English', async () => {
    const res = await proxy(request('/ja/privacy', { ...PAGE_LOAD, 'accept-language': 'en' }));
    expect(res.headers.get('location')).toBe('https://norosi.xyz/privacy');
  });
});
