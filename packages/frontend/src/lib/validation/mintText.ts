/**
 * Mint text is embedded verbatim (after `& < > " '` escaping) into the on-chain
 * SVG. Characters outside the XML 1.0 Char production make that SVG ill-formed,
 * and the image can never be fixed once minted (#426 follow-up). Tab, LF and CR
 * are legal XML and the mint input produces LF on purpose, so they pass.
 *
 * The `u` flag makes the surrogate range match only UNPAIRED surrogates
 * (a paired one is a single astral code point, e.g. an emoji).
 */
const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\uD800-\uDFFF]/u;

export function hasXmlIllegalChars(text: string): boolean {
  return XML_ILLEGAL_CHARS.test(text);
}
