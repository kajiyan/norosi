/**
 * Marquee utilities
 * Shared between CollectionItem, HistoryItem and the map's MapMarquee
 */

/**
 * How many copies of the text a marquee track needs. The track scrolls by one period, so it
 * must cover viewport + period at every moment. Each copy's real width is within 1px of the
 * integer period (measured with scrollWidth, then ceil), so assume the worst, period − 1.
 * No more than that: every extra copy makes the animated layer's bitmap longer.
 */
export function marqueeRepeatCount(viewportLength: number, period: number): number {
  return Math.ceil((viewportLength + period) / Math.max(1, period - 1));
}

/** Full-width space for seamless marquee loop */
export const FULL_WIDTH_SPACE = '\u3000';

/**
 * Prepare message for marquee display
 * Adds full-width space at the end for seamless looping
 * @param message - Original message (can be null/undefined)
 * @returns Prepared message with trailing full-width space
 */
export function prepareMarqueeMessage(message: string | null | undefined): string {
  if (!message) return FULL_WIDTH_SPACE;
  return message.endsWith(FULL_WIDTH_SPACE) ? message : `${message}${FULL_WIDTH_SPACE}`;
}
