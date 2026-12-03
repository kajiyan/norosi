/**
 * Neutralizes hostile GLOBAL CSS injected by the vendored 8th Wall auxiliary
 * scripts on `/ar8` — without touching the vendored files themselves.
 *
 * The problem (device-verified, and reproduced against the live app by
 * injecting the exact rule): `xrextras.js` is a webpack style-loader bundle
 * that, at script evaluation, appends an UNLAYERED `<style>` containing
 *
 *     * { font-family: inherit; box-sizing: inherit; }
 *
 * The app's entire stylesheet (Tailwind v4 via `@import "tailwindcss"`) lives
 * inside `@layer` blocks, and per the CSS cascade-layers spec unlayered author
 * styles beat ALL layered styles regardless of specificity. So the wildcard
 * overrides every app font declaration (preflight's `html { font-family: … }`
 * AND the `.font-sans` utility); `font-family: inherit` then chains up to the
 * root element, where inherit = initial = the UA default — Times / Hiragino
 * Mincho (serif) on iOS Safari. `box-sizing: inherit` likewise defeats
 * preflight's layered `box-sizing: border-box`, dropping the whole page to
 * content-box.
 *
 * Why runtime CSSOM instead of editing the vendor bundle: the engine-binary
 * license (§1.1) requires distributing the vendored files in original form,
 * and the project keeps every vendored lib pristine (git-lfs,
 * `.prettierignore`). Surgically removing the two hostile declarations
 * restores the app cascade while leaving the engine UI intact: its overlays
 * declare explicit 'Nunito' font-families on their own classes, natural
 * font-family inheritance keeps working without the wildcard, and preflight's
 * border-box re-applies globally once it is gone. (Re-inserting the rule
 * scoped to the engine's own containers was considered and rejected as
 * unnecessary for the same reasons.)
 */

export type VendorCssNeutralizerCleanup = () => void;

/**
 * One-shot scrub of every readable stylesheet. Exported separately so tests
 * can drive it directly and so ARView8 can scrub right after EACH engine
 * script evaluates (a classic script's load event fires post-execution) —
 * that per-script scrub is what covers scripts that finish loading after an
 * unmount already disconnected the observer.
 */
export function scrubVendorGlobalCss(doc: Document = document): void {
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // Cross-origin stylesheet — unreadable, and never one of ours; skip.
      continue;
    }
    for (const rule of Array.from(rules)) {
      // Only TOP-LEVEL `*` rules can be the vendor wildcard. The app's own
      // rules are unreachable by this matcher: Tailwind emits them inside
      // `@layer` blocks (CSSLayerBlockRule, not a top-level CSSStyleRule) and
      // preflight's selector is `*, ::before, ::after`, not `*`.
      if (!(rule instanceof CSSStyleRule) || rule.selectorText !== '*') continue;
      const fontFamily = rule.style.getPropertyValue('font-family').trim();
      const boxSizing = rule.style.getPropertyValue('box-sizing').trim();
      if (fontFamily !== 'inherit' && boxSizing !== 'inherit') continue;
      // Drop ONLY the hostile declarations, not the whole rule: no rule-index
      // bookkeeping, iteration stays stable, and re-running is a natural no-op
      // (removeProperty on an absent property does nothing).
      rule.style.removeProperty('font-family');
      rule.style.removeProperty('box-sizing');
    }
  }
}

/**
 * Scrubs now and re-scrubs whenever new styles land in `<head>`. ARView8
 * attaches this BEFORE injecting the engine scripts, so the observer
 * neutralizes xrextras' wildcard in the same microtask checkpoint it is
 * injected — before it can ever paint (no serif flash).
 *
 * The returned cleanup only disconnects the observer. The scrub itself is
 * deliberately permanent: the injected vendor `<style>` outlives the route
 * (the engine scripts stay resident across a soft navigation), so restoring
 * the rule would serif the whole app session on every route after `/ar8`.
 */
export function attachVendorCssNeutralizer(doc: Document = document): VendorCssNeutralizerCleanup {
  scrubVendorGlobalCss(doc);
  const observer = new MutationObserver(() => scrubVendorGlobalCss(doc));
  observer.observe(doc.head, { childList: true, subtree: true });
  return () => observer.disconnect();
}
