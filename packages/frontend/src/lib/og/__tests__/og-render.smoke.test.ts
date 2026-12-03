/**
 * @jest-environment node
 */
import { getOgFontOptions } from '../og-fonts';
import { stripAnimations } from '../strip-animations';
import { buildOgSvgWrapper } from '../generate-og-image';

// Real resvg render against the bundled fonts — the load-bearing visual-regression
// guard for Issue #184. Mirrors the on-chain SVG's `.i{font-family:'Norosi'}` and
// exercises Latin labels, a CJK message (the tofu guard), and the PUA logo glyphs.
//
// The native binary is installed per-platform via pnpm optionalDependencies. If it
// is missing we SKIP locally but FAIL in CI, so the guarantee is never silently lost.

type ResvgCtor = typeof import('@resvg/resvg-js').Resvg;

let Resvg: ResvgCtor | undefined;
let loadErr: unknown;

beforeAll(async () => {
  try {
    Resvg = (await import('@resvg/resvg-js')).Resvg;
  } catch (e) {
    loadErr = e;
  }
});

const wrap = (body: string, style = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="80">${style}${body}</svg>`;

const text = (content: string, cls = ''): string =>
  `<text${cls ? ` class="${cls}"` : ''} x="6" y="52" font-size="40" fill="#000">${content}</text>`;

// The NOROSI logo / weather-icon glyphs live in the PUA range U+E900..U+E90C.
const NOROSI_PUA = String.fromCodePoint(0xe900, 0xe90c);

// Count rendered (non-transparent) pixels from the RGBA buffer — 0 ⇒ tofu/blank.
function inkPixels(svg: string, font: Awaited<ReturnType<typeof getOgFontOptions>>): number {
  const img = new Resvg!(svg, { fitTo: { mode: 'original' }, font }).render();
  const px = img.pixels;
  let ink = 0;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] > 0) ink++;
  }
  return ink;
}

// Mirror the on-chain Fumi SVG <style> (Fumi.sol _generateSVG): every text node
// inherits an explicit, fully-unresolved family stack. This exercises the REAL
// production path — resvg must fall back `system-ui,…,Arial` → defaultFontFamily —
// not the simpler no-style default, so a regression there can't pass unnoticed.
const PROD_STYLE =
  '<style>' +
  'text{font:300 16px/1 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial}' +
  ".t{font-weight:700}.i{font-family:'Norosi'}" +
  '</style>';

const CJK_SVG = wrap(text('日本語テスト'), PROD_STYLE);

const CASES: { name: string; svg: string }[] = [
  {
    name: 'Latin message (text{} stack → default family)',
    svg: wrap(text('Hello 123'), PROD_STYLE),
  },
  { name: 'Bold coordinate label (.t weight 700)', svg: wrap(text('35.6 139.7', 't'), PROD_STYLE) },
  { name: 'Norosi logo PUA (.i)', svg: wrap(text(NOROSI_PUA, 'i'), PROD_STYLE) },
];

describe('OG render smoke (real resvg + bundled fonts) — Issue #184', () => {
  it('has the @resvg/resvg-js native binary (required in CI)', () => {
    if (!Resvg && process.env.CI) {
      throw new Error(`@resvg/resvg-js native binary unavailable in CI: ${String(loadErr)}`);
    }
    if (!Resvg) {
      console.warn(
        '[og-render.smoke] native resvg binary unavailable — skipping render assertions locally',
      );
    }
    expect(true).toBe(true);
  });

  it.each(CASES)('renders non-blank ink for $name', async ({ svg }) => {
    if (!Resvg) return; // local-only skip; CI is guarded by the test above
    const font = await getOgFontOptions();
    expect(inkPixels(svg, font)).toBeGreaterThan(0);
  });

  // `ink > 0` cannot distinguish real CJK glyphs from .notdef/tofu boxes: a wrong-but-
  // loaded face DOES draw visible boxes (measured: Norosi-only renders this string with
  // MORE ink than the real Noto render). So compare the production render byte-for-byte
  // against a known-tofu control — the same SVG forced through the Norosi face (no
  // kana/kanji). Both are produced by the same binary in-process, so the comparison is
  // platform-stable. If font resolution ever regresses to a non-Japanese face, the
  // production output would equal the tofu output and this fails.
  it('renders real Japanese glyphs, not .notdef/tofu boxes, for a CJK message', async () => {
    if (!Resvg) return;
    const font = await getOgFontOptions();

    const real = new Resvg!(CJK_SVG, { fitTo: { mode: 'original' }, font }).render().asPng();
    const tofu = new Resvg!(CJK_SVG, {
      fitTo: { mode: 'original' },
      font: {
        loadSystemFonts: false,
        fontFiles: font.fontFiles.filter((p) => /Norosi/.test(p)),
        defaultFontFamily: 'Norosi',
      },
    })
      .render()
      .asPng();

    expect(real.equals(tofu)).toBe(false); // real Japanese ≠ tofu boxes
    expect(inkPixels(CJK_SVG, font)).toBeGreaterThan(0); // and not blank
  });

  // colorIndex 13 maps to PUA U+E90D (`_colorIndexToUnicode`), which the Norosi face
  // (U+E900..E90C) has no glyph for. On-chain it's hidden via the `.static` mode; the
  // OG pipeline (stripAnimations → buildOgSvgWrapper) must preserve that hiding, else
  // the icon renders a .notdef tofu box. Assert the static render hides it vs the
  // non-static one that exposes it.
  it('keeps the colorIndex-13 (.static) icon hidden in the OG — no U+E90D tofu box', async () => {
    if (!Resvg) return;
    const font = await getOgFontOptions();
    const inner = (cls: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"${cls}>` +
      "<style>.static .wm,.static .wp,.static .i,.static .ts,.static .icon{display:none}.i{font-family:'Norosi'}</style>" +
      `<text class="t i tl" x="152" y="120" font-size="40">${String.fromCodePoint(0xe90d)}</text>` +
      '</svg>';
    // buildOgSvgWrapper paints an opaque white background, so count non-white (drawn)
    // pixels rather than alpha here.
    const drawnPixels = (cls: string): number => {
      const svg = buildOgSvgWrapper(stripAnimations(inner(cls)));
      const px = new Resvg!(svg, { fitTo: { mode: 'original' }, font }).render().pixels;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] > 0 && !(px[i] > 250 && px[i + 1] > 250 && px[i + 2] > 250)) n++;
      }
      return n;
    };

    const staticOg = drawnPixels(' class="static"'); // colorIndex 13 → icon hidden
    const exposedOg = drawnPixels(''); // non-static → the E90D .notdef box shows

    expect(exposedOg).toBeGreaterThan(staticOg + 100); // hiding actually removes the box
    expect(staticOg).toBeLessThan(50); // and the static render draws nothing here
  });
});
