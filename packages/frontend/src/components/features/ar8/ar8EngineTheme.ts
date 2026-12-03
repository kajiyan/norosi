/**
 * NOROSI theme for the 8th Wall engine's built-in UI on `/ar8` — applied at
 * runtime, WITHOUT modifying the vendored files (the engine-binary license
 * §1.1 requires distributing them in original form; runtime CSS overrides are
 * not a modification of the distributed files).
 *
 * What it themes (the engine surfaces of a normal mobile session):
 *  - the xr.js iOS device-motion permission dialog (`.prompt-box-8w` — Nunito,
 *    purple #7611B7) → the NOROSI dialog language (white card, radius 16px,
 *    Inter, body copy per the app modal: text-base / leading-relaxed /
 *    gray-500). The buttons reproduce the `ui/Button` component EXACTLY
 *    (`Button.tsx` triple layer + `Button.css`): outer 2px solid stone-600
 *    border → 2px white gap (padding + content-box fill) → variant fill →
 *    the signature 1px-dash/1px-gap line drawn with the SAME four
 *    repeating-linear-gradient layers as `Button.css`, painted on an
 *    inset ::before (native `border: dashed` has a ~3px pattern and was
 *    visibly off-brand next to the real Button). Cancel = outline variant,
 *    Continue = default variant, 40%/60% split + 8px gap like the mint
 *    modal's button row.
 *  - the xrextras loading screen chrome (fonts, the "Tap 'Allow'" camera
 *    banner, permission-error sub-screens, the purple `.main-button`);
 *    `#loadImage` is resized/re-timed so the swapped-in spinner asset
 *    (`/images/ar8/load-spinner.svg`, the MapControls drag-loading artwork)
 *    spins exactly like the app's `animate-spin` (1s linear) instead of
 *    xrextras' 1.1s cubic-bezier. The rotate-only keyframes drop the engine's
 *    translate(-50%,-50%), so centering comes from the negative margins —
 *    same trick the engine's own `.spin` relies on.
 *  - the xrextras runtime-error overlay (fonts/background);
 *  - the desktop/QR landing page: the `landing-page` schema attribute themes
 *    colors, but its child elements carry their own `font-family: "Nunito"`
 *    classes that beat the inherited font — `.landing8-container *` (0,1,1)
 *    out-specifies those (0,1,0) rules regardless of order.
 *  - the "powered by 8th Wall" badges (`.poweredby-img`, `.poweredby-img-8w`)
 *    → hidden. License basis (verified against the vendored xr/LICENSE §3 and
 *    8thwall.org/docs/open-source): attribution for self-hosted WEB apps is
 *    satisfied by RETAINING the Niantic copyright/Agreement notices (the
 *    intact xr.js header + the publicly served xr/LICENSE) — the badge is not
 *    the required attribution mechanism; the old "badge may not be removed"
 *    rule was hosted-platform ToS, retired 2026-02-28. §3.3 (no implied
 *    endorsement) is unaffected by hiding it.
 *
 * Loading-screen COLORS and the spinner image are deliberately NOT set here:
 * they go through xrextras' own documented schema
 * (`xrextras-loading="loadBackgroundColor: …; cameraBackgroundColor: …;
 * loadImage: #norosiLoadSpinner"` in ARView8) — the sanctioned API wins over
 * CSS fights where one exists.
 *
 * Cascade strategy: xr.js PREPENDS its stylesheet to <head> (lowest priority
 * at equal specificity) but xrextras APPENDS its styles at script evaluation —
 * later than any static app CSS. And any Tailwind-layered app CSS loses to the
 * engine's unlayered styles outright. So this theme is UNLAYERED raw CSS in a
 * runtime-injected <style> that a head MutationObserver keeps as the LAST
 * head element (same proven pattern as ./vendorCssNeutralizer) — it wins every
 * source-order tie against whatever the engine injects, whenever it injects.
 */

const STYLE_ID = 'norosi-ar8-engine-theme';

// The app font stack (globals.css @theme --font-sans, inlined here because
// Tailwind v4's `inline` theme does not emit a --font-sans custom property;
// --font-inter IS defined on <html> by next/font, --font-ja-lead by globals.css
// on Japanese pages).
const FONT_SANS = `var(--font-ja-lead,) var(--font-inter), 'Helvetica Neue', Arial, 'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'Noto Sans JP', sans-serif`;

const INK = '#57534e'; // stone-600 — the NOROSI border/ink colour
const BODY_TEXT = '#6a7282'; // gray-500 — modal body copy (MintDialogContent)
const DARK_BG = '#0a0a0a'; // the /ar8 chrome dark token (ar8 layout themeColor)

// The four-layer 1px-dash/1px-gap border from ui/Button/Button.css, verbatim
// (top / right / bottom / left edges as repeating gradients). Painted on an
// inset ::before instead of the app's innermost <div> — same pixels, no extra
// DOM (the engine owns the button markup).
const dashedEdges = (color: string) => `
  background-image: repeating-linear-gradient(90deg, ${color} 0, ${color} 1px, transparent 1px, transparent 2px),
    repeating-linear-gradient(180deg, ${color} 0, ${color} 1px, transparent 1px, transparent 2px),
    repeating-linear-gradient(90deg, ${color} 0, ${color} 1px, transparent 1px, transparent 2px),
    repeating-linear-gradient(180deg, ${color} 0, ${color} 1px, transparent 1px, transparent 2px);
  background-size: 100% 1px, 1px 100%, 100% 1px, 1px 100%;
  background-position: left top, right top, left bottom, left top;
  background-repeat: repeat-x, repeat-y, repeat-x, repeat-y;`;

export const AR8_ENGINE_THEME_CSS = `
/* ===== xr.js iOS device-motion permission dialog (.prompt-box-8w) =====
   Selector note: xrextras layers a DARK skin over the engine's base prompt
   styles with "body:not(.xrextras-old-style) .prompt-box-8w" (specificity
   0,2,1) — a bare class (0,1,0) loses to it regardless of source order. These
   selectors are bumped to (0,2,1) with body + a doubled class, so they TIE
   the skin and win because this style is kept LAST in head. */
body .prompt-box-8w.prompt-box-8w {
  font-family: ${FONT_SANS};
  background-color: #ffffff;
  color: ${BODY_TEXT};
  border-radius: 16px;
  filter: none;
  box-shadow: 0px 9px 7px 0px rgba(0, 0, 0, 0.1);
  font-size: 16px;
  width: 21em;
  padding: 16px;
}
/* Body copy per the app modal (MintDialogContent): text-base / leading-relaxed
   / gray-500, regular weight. */
body .prompt-box-8w.prompt-box-8w p {
  margin: 8px 8px 20px;
  font-size: 16px;
  line-height: 1.625;
  font-weight: 400;
  color: ${BODY_TEXT};
}
/* Button row like the mint modal: 8px gap, Cancel 40% / primary 60%. */
body .prompt-box-8w .prompt-button-container-8w {
  display: flex;
  gap: 8px;
}
/* ui/Button outline variant (= modal Cancel), single-element reproduction:
   real 2px solid border, 2px padding = the white gap ring, ::before draws the
   1px/1px dashed line. Offset maths: in the app the line sits 4px inside the
   solid border (L1 padding 2 + L2 border 1 + L2 padding 1). Absolute offsets
   resolve against the PADDING box (the border is already excluded), so the
   ::before inset is 4px — NOT 6px, which read as a visibly wider gap than the
   real Button (caught by user visual review). */
body .prompt-button-8w.prompt-button-8w {
  position: relative;
  flex: 1 1 40%;
  min-width: 0;
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 2px;
  border: 2px solid ${INK};
  border-radius: 0;
  background: #ffffff;
  color: ${INK};
  font-family: ${FONT_SANS};
  font-size: 0.9375rem;
  line-height: 1.2;
  letter-spacing: 0.005em;
  font-weight: 400;
  text-transform: none;
  text-shadow: none;
  box-shadow: none;
}
body .prompt-button-8w.prompt-button-8w::before {
  content: '';
  position: absolute;
  top: 4px;
  right: 4px;
  bottom: 4px;
  left: 4px;
  pointer-events: none;${dashedEdges('rgb(87, 83, 78)')}
}
/* ui/Button default variant (= modal Light/Mint): stone-600 fill inside the
   white gap (content-box layer), white dashed line. */
body .prompt-button-8w.button-primary-8w {
  flex-basis: 60%;
  color: #ffffff;
  background: linear-gradient(${INK}, ${INK}) content-box, #ffffff;
}
body .prompt-button-8w.button-primary-8w::before {${dashedEdges('white')}
}

/* ===== xrextras loading screen chrome ===== */
#loadingContainer {
  font-family: ${FONT_SANS};
}
/* Match the MapControls drag-loading spinner exactly: 32px artwork spun at
   the app's animate-spin timing (1s linear), not xrextras' 1.1s cubic-bezier.
   Rotate-only keyframes replace the engine's translate(-50%,-50%), so the
   -16px margins do the centering (the engine's own .spin works the same way). */
#loadImage {
  width: 32px;
  height: 32px;
  margin-top: -16px;
  margin-left: -16px;
  animation: norosi-ar8-spin 1s linear infinite;
}
/* BOTH keyframes must be explicit: with only "to", the 0% frame is
   synthesized from the underlying computed transform — the vendored
   translate(-50%,-50%) — and the browser matrix-interpolates translate →
   rotate (drift + a snap every cycle) instead of spinning. An explicit
   rotate(0) "from" replaces the underlying transform for the whole
   animation, exactly like the engine's own .spin keyframes do. */
@keyframes norosi-ar8-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
#requestingCameraPermissions {
  font-family: ${FONT_SANS};
  background-color: ${INK};
  font-size: 1.05em;
  font-weight: 600;
}
.permission-error {
  font-family: ${FONT_SANS};
  background-color: ${DARK_BG};
}
/* Error-screen action button — ui/Button default variant, same technique as
   the prompt buttons above. */
.main-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  min-width: 12em;
  padding: 2px;
  border: 2px solid ${INK};
  border-radius: 0;
  background: linear-gradient(${INK}, ${INK}) content-box, #ffffff;
  color: #ffffff;
  font-family: ${FONT_SANS};
  font-size: 0.9375rem;
  line-height: 1.2;
  letter-spacing: 0.005em;
}
.main-button::before {
  content: '';
  position: absolute;
  top: 4px;
  right: 4px;
  bottom: 4px;
  left: 4px;
  pointer-events: none;${dashedEdges('white')}
}

/* ===== xrextras runtime-error overlay ===== */
#runtimeErrorContainer {
  background-color: ${DARK_BG};
}
.error-text-header,
.error-text-hint,
.error-text-detail {
  font-family: ${FONT_SANS};
}

/* ===== desktop/QR landing page typography =====
   The landing-page schema attribute handles colors, but its children carry
   their own vendor font-family classes (0,1,0) that beat the inherited font —
   (0,1,1) out-specifies them regardless of order. */
.landing8-container,
.landing8-container * {
  font-family: ${FONT_SANS};
}

/* ===== "powered by 8th Wall" badges (license-verified permissible) =====
   .poweredby-img (xrextras loading / landing error screens), .poweredby-img-8w
   (xr.js immersive screen), .landing8-attribution-logo (the landing page's
   inline SVG, aria-label "powered by 8th Wall"). */
.poweredby-img,
.poweredby-img-8w,
.landing8-attribution-logo {
  display: none !important;
}
`;

export type Ar8EngineThemeCleanup = () => void;

/**
 * Injects the theme <style> and keeps it the LAST element of <head> so it
 * wins every source-order tie against engine styles injected later. Idempotent
 * across remounts (one element, by id). Cleanup disconnects the observer and
 * removes the style (the engine overlays are torn down with the scene, so
 * nothing themed outlives the route).
 */
export function attachAr8EngineTheme(doc: Document = document): Ar8EngineThemeCleanup {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = AR8_ENGINE_THEME_CSS;
  }
  const el = style;
  const ensureLast = () => {
    // appendChild MOVES an already-attached node to the end. The observer
    // fires for our own move too, but lastElementChild === el then no-ops it.
    if (doc.head.lastElementChild !== el) doc.head.appendChild(el);
  };
  ensureLast();
  const observer = new MutationObserver(ensureLast);
  observer.observe(doc.head, { childList: true });
  return () => {
    observer.disconnect();
    el.remove();
  };
}
