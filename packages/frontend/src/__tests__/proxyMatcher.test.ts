/**
 * @jest-environment node
 */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config } from '../proxy';

const matches = (pathname: string) =>
  unstable_doesMiddlewareMatch({ config, url: `https://norosi.xyz${pathname}` });

describe('proxy matcher', () => {
  it.each([
    '/',
    '/privacy',
    '/collection/0x0000000000000000000000000000000000000001',
    '/item/polygon/0xCD33d337b5f25f417689E2aB249125DaB8AD90C8/1',
    '/@35.6789,139.7654,16z',
    '/@35.6789,139.7654,16.5z',
    '/%4035.6789,139.7654,16z',
    '/ar',
    '/ar/@35.6,139.7,16z',
    '/en',
    '/en/ar/@35.6,139.7,16z',
    '/ja/@35.6,139.7,16z',
  ])('runs on page %s', (pathname) => {
    expect(matches(pathname)).toBe(true);
  });

  it.each([
    '/api/config',
    '/api/og/1',
    '/_next/static/chunks/app.js',
    '/og-image.jpg',
    '/collection.png',
    '/favicon.ico',
    '/vendor/8thwall/xr/LICENSE',
  ])('skips %s', (pathname) => {
    expect(matches(pathname)).toBe(false);
  });

  // The CDN serves public/ top-level directories straight from S3; the proxy must not
  // claim them. A new directory fails here until the matcher lists it.
  it('skips every public/ top-level directory', () => {
    const publicDir = path.join(__dirname, '../../public');
    const dirs = readdirSync(publicDir).filter((name) =>
      statSync(path.join(publicDir, name)).isDirectory(),
    );
    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) {
      expect([dir, matches(`/${dir}`), matches(`/${dir}/file`)]).toEqual([dir, false, false]);
    }
  });
});
