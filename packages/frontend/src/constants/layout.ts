/**
 * Layout dimension constants
 * Centralized values for Header and Bar component heights
 */
export const LAYOUT = {
  /**
   * Fixed-header height in px. The header is a 56px content row
   * (40px size-"sm" wallet button + py-2 16px) PLUS an 8px gradient stripe
   * (`h-2`) at its bottom = 64px total. This value MUST include the stripe;
   * otherwise getLayoutPadding reserves too little and the stripe overlaps the
   * first 8px of fixed-header pages (collection / history / item-detail / map)
   * and skews the item-detail auto-scroll target. See Header.tsx.
   */
  HEADER_HEIGHT: 64,
  BAR_HEIGHT: 52,
} as const;

/**
 * Get layout padding styles accounting for safe-area-inset
 * Use this for main content areas that need to account for Header and Bar
 */
export const getLayoutPadding = () => ({
  paddingTop: `calc(env(safe-area-inset-top, 0px) + ${LAYOUT.HEADER_HEIGHT}px)`,
  paddingBottom: `calc(env(safe-area-inset-bottom, 0px) + ${LAYOUT.BAR_HEIGHT}px)`,
});
