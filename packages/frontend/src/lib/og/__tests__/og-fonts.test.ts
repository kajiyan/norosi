/**
 * @jest-environment node
 */
import { existsSync } from 'node:fs';
import { basename } from 'node:path';

import { ensureOgFonts, getOgFontOptions, NOTO_FAMILY } from '../og-fonts';

// Real font materialization (no mocks). Node env: resvg/fonts are server-only and
// the materialize path writes to os.tmpdir(). (Issue #184)
describe('og-fonts', () => {
  it('exposes the fontTools-verified Noto family', () => {
    expect(NOTO_FAMILY).toBe('Noto Sans JP');
  });

  it('getOgFontOptions disables system fonts and lists the 3 bundled faces on disk', async () => {
    const opts = await getOgFontOptions();

    expect(opts.loadSystemFonts).toBe(false);
    expect(opts.defaultFontFamily).toBe('Noto Sans JP');
    expect(opts.fontFiles).toHaveLength(3);

    expect(opts.fontFiles.map((p) => basename(p))).toEqual(
      expect.arrayContaining([
        'NotoSansJP-Regular.otf',
        'NotoSansJP-Bold.otf',
        'Norosi-Regular.otf',
      ]),
    );

    for (const p of opts.fontFiles) {
      expect(existsSync(p)).toBe(true);
    }
  });

  it('memoizes materialization (one cold-start pass)', async () => {
    const a = await ensureOgFonts();
    const b = await ensureOgFonts();
    expect(a).toBe(b);
  });
});
