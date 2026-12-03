import { SaxesParser } from 'saxes';

// Not only a test helper: scripts/check-token-uris.ts uses these checks as the gate before
// setRenderer / the irreversible lockRenderer(). Tighten them freely; never loosen one to make
// a single test pass — that weakens the gate for every token.

/**
 * Throws unless `xml` is well-formed XML 1.0 — including the Char production
 * (no NUL / C0 controls / U+FFFE / U+FFFF), which is exactly what a browser's
 * SVG parser enforces and what a string-includes assertion cannot see.
 */
export function assertWellFormedXml(xml: string): void {
  const parser = new SaxesParser();
  parser.on('error', (e) => {
    throw e;
  });
  parser.write(xml).close();
}

/**
 * Decodes base64 the way a browser's data-URL loader does (WHATWG "forgiving-base64"), and
 * throws where the browser would refuse the resource. `Buffer.from(x, 'base64')` cannot be
 * used for this: it silently accepts what browsers reject. That gap is Issue #426 — the V1
 * font's base64 had a length of 4n+1, every browser dropped the font, and no check noticed.
 */
export function decodeForgivingBase64(payload: string, what: string): Buffer {
  let data = payload.replace(/[\t\n\f\r ]/g, '');
  if (data.length % 4 === 0) data = data.replace(/={1,2}$/, '');
  if (data.length % 4 === 1) {
    throw new Error(`${what}: base64 length ${data.length} is 4n+1 — browsers cannot decode it`);
  }
  if (!/^[A-Za-z0-9+/]*$/.test(data)) {
    throw new Error(`${what}: base64 contains a character outside the alphabet`);
  }
  return Buffer.from(data, 'base64');
}

/**
 * Throws unless everything the SVG needs is inside it and loadable:
 *  - every embedded `data:` URL with base64 content decodes (fonts, images);
 *  - nothing points outside the document (`href` / `src` / `url(...)` / `@import` may only be
 *    `#id` or `data:`), so the image cannot lose a part when a server goes away.
 * Well-formed XML is not enough: a broken embedded font is still well-formed.
 *
 * Only where a browser looks for a reference: attribute values and the contents of
 * `<style>`. The text a user wrote is not searched — a message that reads `url(a)` is six
 * letters, and must not let anyone make a renderer's check fail.
 *
 * Not a CSS or HTML parser. What it does not recognise: a CSS function that takes a bare
 * string as a URL (`image-set("…")` — write `url()`), and HTML inside `<foreignObject>`
 * beyond `href` / `src`.
 */
export function assertSelfContainedSvg(svg: string): void {
  const targets: string[] = []; // everything the document would load
  const css: string[] = []; // every attribute value and every <style> body
  let styleDepth = 0;
  const parser = new SaxesParser();
  parser.on('error', (e) => {
    throw e;
  });
  parser.on('opentag', (tag) => {
    if (tag.name.toLowerCase() === 'style') styleDepth++;
    for (const [name, value] of Object.entries(tag.attributes as Record<string, string>)) {
      if (/^(?:xlink:href|href|src)$/i.test(name)) targets.push(value);
      css.push(value);
    }
  });
  parser.on('closetag', (tag) => {
    if (tag.name.toLowerCase() === 'style') styleDepth--;
  });
  const styleText = (text: string) => {
    if (styleDepth > 0) css.push(text);
  };
  parser.on('text', styleText);
  parser.on('cdata', styleText);
  parser.write(svg).close();

  for (const part of css) {
    // url("…") / url('…') / url(bare). The whole of a quoted URL, white space included.
    for (const m of part.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')]*?))\s*\)/gi)) {
      if (m[3] !== undefined && /\s/.test(m[3])) {
        // CSS does not read this as a URL at all (a "bad url" token): nothing is loaded.
        throw new Error(`url(${m[3].slice(0, 40)}…) has white space in an unquoted url()`);
      }
      targets.push(m[1] ?? m[2] ?? m[3]);
    }
    // @import "…" — with or without a space; `@import url(…)` is caught above.
    for (const m of part.matchAll(/@import\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      targets.push(m[1] ?? m[2]);
    }
  }
  let n = 0;
  for (const raw of targets) {
    const target = raw.trim();
    if (target.startsWith('#')) continue;
    if (!/^data:/i.test(target)) {
      throw new Error(`the SVG refers to something outside itself: ${target.slice(0, 80)}`);
    }
    // A data URL, read to its end as a browser reads it: `data:[<type>][;base64],<body>`.
    const what = `embedded data URL #${++n} (${target.slice(0, 40)}…)`;
    const comma = target.indexOf(',');
    if (comma < 0) throw new Error(`${what} has no comma: not a data URL`);
    const body = target.slice(comma + 1);
    const isBase64 = /;\s*base64\s*$/i.test(target.slice(0, comma));
    if (isBase64 ? decodeForgivingBase64(body, what).length === 0 : body.length === 0) {
      throw new Error(`embedded data URL #${n} is empty`);
    }
  }
}

/**
 * Bytes as UTF-8 text, or an error: `fatal` makes malformed UTF-8 throw instead of turning
 * into U+FFFD (`Buffer.toString('utf8')` substitutes, and the result still parses as JSON
 * or XML). A marketplace that reads UTF-8 strictly shows neither.
 */
export function strictUtf8(bytes: Buffer, what: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${what} is not valid UTF-8`);
  }
}

/** Decodes a `data:application/json;base64,…` URI: browser-grade base64, strict UTF-8, JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function decodeJsonDataUri(uri: string, what: string): any {
  const prefix = 'data:application/json;base64,';
  if (!uri.startsWith(prefix)) throw new Error(`${what} is not a base64 JSON data URI`);
  return JSON.parse(
    strictUtf8(decodeForgivingBase64(uri.slice(prefix.length), what), `the ${what} JSON`),
  );
}

/** Decode a `data:application/json;base64,…` tokenURI into its JSON and its SVG text. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function decodeTokenUri(uri: string): { json: any; svg: string } {
  const json = decodeJsonDataUri(uri, 'tokenURI');
  const imgPrefix = 'data:image/svg+xml;base64,';
  if (!json.image?.startsWith(imgPrefix)) throw new Error('image is not a base64 SVG data URI');
  const svg = strictUtf8(
    decodeForgivingBase64(json.image.slice(imgPrefix.length), 'image'),
    'the SVG',
  );
  return { json, svg };
}

/**
 * The 54 cells of the message grid as drawn: the content of each cell's
 * `<tspan x=".." y="..">`, placed by its coordinates ('' for an empty cell).
 * Throws when the <text> element holds anything but well-placed cells.
 */
export function messageGrid(svg: string): string[] {
  const text = /<text text-anchor="middle">(.*?)<\/text>/s.exec(svg);
  if (!text) throw new Error('message <text> element not found');
  const cells: string[] = Array(54).fill('');
  let consumed = 0;
  let last = -1;
  for (const m of text[1].matchAll(/<tspan x="(\d+)" y="(\d+)">([^<]*)<\/tspan>/g)) {
    const col = (Number(m[1]) - 72) / 32;
    const row = (Number(m[2]) - 74) / 48;
    if (
      !Number.isInteger(col) ||
      col < 0 ||
      col > 8 ||
      !Number.isInteger(row) ||
      row < 0 ||
      row > 5
    ) {
      throw new Error(`a cell is off the grid: x=${m[1]} y=${m[2]}`);
    }
    const index = row * 9 + col;
    if (index <= last) throw new Error(`cells are not in reading order at x=${m[1]} y=${m[2]}`);
    // Fumi leaves a cell out for ASCII white space (and never writes an empty one). A
    // full-width or no-break space is a character like any other: it is drawn in its cell.
    if (m[3] === '' || /[ \t\r\n]/.test(m[3])) {
      throw new Error(`cell ${index} holds ASCII white space or nothing`);
    }
    last = index;
    cells[index] = m[3]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
    consumed += m[0].length;
  }
  if (consumed !== text[1].length) throw new Error('the message <text> holds more than cells');
  return cells;
}

/** The grid as one string: `·` for an empty cell, trailing empty cells trimmed. */
export function messageCells(svg: string): string {
  return messageGrid(svg)
    .map((c) => (c === '' ? '·' : c))
    .join('')
    .replace(/·+$/, '');
}
