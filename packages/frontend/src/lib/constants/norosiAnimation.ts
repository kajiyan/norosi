/**
 * @fileoverview Norosi2D animation timing and configuration constants
 * Used by MintDialogContent and RelayMintDialogContent for consistent animation behavior
 */

/**
 * Phased animation timing constants for Norosi2D dialog backgrounds
 *
 * Animation sequence:
 * 1. Dialog opens -> Wait for colorIndex capture
 * 2. INIT_DELAY_MS -> Mount Norosi2D (invisible)
 * 3. GRAYSCALE_DURATION_MS -> Fade in with grayscale filter
 * 4. (RelayMint only) SCROLL_ANIMATION_DELAY_MS -> Begin sliding the strip from the
 *    relay source's paper up to the new one
 * 5. SCROLL_ANIMATION_DURATION_MS -> Complete the slide
 */
export const NOROSI_ANIMATION_TIMING = {
  /** Wait time for Paper.js canvas initialization (canvas mount + scope setup) */
  INIT_DELAY_MS: 100,
  /** Grayscale display duration for visual stabilization before color reveal */
  GRAYSCALE_DURATION_MS: 250,
  /** Delay before scroll animation starts (after grayscale ends) - RelayMint only */
  SCROLL_ANIMATION_DELAY_MS: 500,
  /** Duration of scroll animation - RelayMint only */
  SCROLL_ANIMATION_DURATION_MS: 3000,
} as const;

/**
 * Height ratios for wave groups
 *
 * The relay dialog sizes its two groups from the measured strip sections
 * (RelayMintDialogContent), so only the basic mint's single group is fixed here.
 */
export const NOROSI_HEIGHT_RATIOS = {
  /** Single group for basic mint */
  SINGLE: 1.0,
} as const;

/**
 * Pre-computed height ratio arrays for Norosi2D groupHeightRatio prop
 * Note: Using explicit types instead of `as const` for array mutability compatibility with Norosi2DProps
 */
export const NOROSI_GROUP_HEIGHT_RATIOS: {
  SINGLE: number[];
} = {
  /** Single group (basic mint) */
  SINGLE: [NOROSI_HEIGHT_RATIOS.SINGLE],
};

/**
 * Default Norosi2D visual configuration for modal backgrounds
 */
export const NOROSI_MODAL_DEFAULTS = {
  /** Container opacity when visible */
  VISIBLE_OPACITY: 0.6,
  /** Wave stroke width */
  STROKE_WIDTH: 10,
  /** Default wave count (based on refCount=0 logic from Fumi.sol) */
  DEFAULT_LINES_COUNT: 3,
  /** Horizontal spread between wave lines */
  LINE_SPREAD: 0.05,
  /** Gradient positions matching Fumi.sol */
  GRADIENT_POSITIONS: [0, 0.7, 1.0] as [number, number, number],
} as const;
