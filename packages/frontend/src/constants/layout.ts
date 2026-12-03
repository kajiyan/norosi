/**
 * Layout dimension constants
 * Centralized values for Header and Bar component heights
 */
export const LAYOUT = {
  /**
   * Fixed-header height in px. The header is a 56px white content row
   * (40px size-"sm" wallet button + py-2 16px) PLUS an 8px hatched stripe
   * (`h-2`) at its bottom = 64px total. Scrolling pages (collection / item-detail)
   * start their content below the stripe and the item-detail auto-scroll target
   * uses this value; full-bleed views opt into running under the (transparent)
   * stripe via `getLayoutPadding({ underStripe: true })`. See Header.tsx.
   */
  HEADER_HEIGHT: 64,
  /** The header's transparent hatched stripe (Figma: content shows through it). */
  HEADER_STRIPE_HEIGHT: 8,
  /**
   * Vertical footprint of the floating bottom Bar above the safe area: 16px gap +
   * 44px pill + BAR_OVERHANG. See ui/Bar.
   */
  BAR_HEIGHT: 66,
  /** How far the 56px center button overhangs the 44px pill, top and bottom. */
  BAR_OVERHANG: 6,
} as const;

/**
 * CSS length from the viewport bottom to just above the floating Bar (+ `extraPx`).
 * Use it to lift bottom-anchored UI on pages that run full-bleed behind the Bar (map).
 * `--bar-safe-bottom` (globals.css) is the bottom safe-area inset, or 0 in a home-screen app.
 */
export const getBarClearance = (extraPx = 0) =>
  `calc(var(--bar-safe-bottom) + ${LAYOUT.BAR_HEIGHT + extraPx}px)`;

/**
 * Get layout padding styles accounting for safe-area-inset
 * Use this for main content areas that need to account for Header and Bar.
 *
 * @param underStripe Start the content under the header's transparent hatched stripe
 *   (map / AR / history per Figma) instead of below it.
 * @param underBar Run the content behind the floating Bar (no bottom padding); lift
 *   bottom-anchored UI with getBarClearance() instead.
 */
export const getLayoutPadding = ({ underStripe = false, underBar = false } = {}) => ({
  paddingTop: `calc(env(safe-area-inset-top, 0px) + ${
    LAYOUT.HEADER_HEIGHT - (underStripe ? LAYOUT.HEADER_STRIPE_HEIGHT : 0)
  }px)`,
  ...(underBar ? {} : { paddingBottom: getBarClearance() }),
});
