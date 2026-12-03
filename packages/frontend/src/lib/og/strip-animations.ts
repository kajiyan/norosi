/**
 * Strips CSS *animations* from a Fumi.sol-generated SVG to produce a static frame for
 * the OG PNG. Removes @keyframes blocks and `animation:` declarations only.
 *
 * It deliberately PRESERVES the `.static` class and its `display:none` rules
 * (colorIndex == 13): that is the token's own "static mode", which hides the animated
 * waves, the timestamp, and the `.i` color icon, and the OG image must match the
 * on-chain/browser appearance. Un-hiding them also exposed the colorIndex-13 icon
 * codepoint U+E90D, which has NO glyph in the Norosi face (it spans U+E900..E90C) and
 * so rendered as a `.notdef` tofu box once fonts were bundled. (Issue #184.)
 */
export function stripAnimations(svg: string): string {
  let result = svg;

  // Remove @keyframes blocks (handles nested braces like `@keyframes x{to{...}}`)
  result = result.replace(/@keyframes\s+\w+\s*\{[^}]*(?:\{[^}]*\}[^}]*)*\}/g, '');

  // Remove animation: properties from style rules
  result = result.replace(/animation:[^;}"]+[;]?/g, '');

  return result;
}
