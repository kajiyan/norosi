/**
 * @jest-environment node
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

/**
 * Translation guard (#50 PR16): text a visitor reads or hears must come from the catalogs
 * (src/i18n/messages), so a new hardcoded English string fails here instead of showing up
 * untranslated on the Japanese pages. Fix a failure by adding a catalog key, or, when the
 * text is deliberate, by listing it below with the reason.
 *
 * It flags, in application TSX, any text containing a letter (any script) that is:
 *  - JSX text (`<p>Hello</p>`),
 *  - a string or template rendered as a child (`{'Hello'}`, `{ok ? 'Yes' : 'No'}`),
 *  - the value of an attribute that is read out or shown (aria-label, alt, title, …).
 * Symbols, digits and whitespace pass; so do strings passed to functions (`t('key')`).
 * Like ESLint's jsx-no-literals, it reads literals written where they render: text that
 * reaches JSX through a variable, an object or a spread is out of its reach.
 */
const SRC = resolve(__dirname, '../..');

/** Attributes whose value a screen reader announces or a visitor sees. */
const ANNOUNCED_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
  'alt',
  'title',
  'placeholder',
]);

/** Files whose literal text is deliberate (paths relative to src/). */
const EXEMPT_FILES: Record<string, string> = {
  'app/[locale]/privacy/PrivacyContent.ja.tsx': 'the policy is one whole document per language',
  'app/[locale]/privacy/PrivacyContent.en.tsx': 'the policy is one whole document per language',
  'app/global-error.tsx': 'outside the locale tree, so Japanese and English side by side',
  'app/not-found.tsx': 'outside the locale tree, so Japanese and English side by side',
  'app/[locale]/dev/norosi-3d/Norosi3DStage.tsx':
    'dev-only smoke tuning page (404 in production builds), never shown to visitors',
  'components/features/Header/NetworkSelector.tsx':
    'not mounted (kept for a future multi-chain menu): translate before mounting it',
  'utils/wallet.tsx': 'only feeds NetworkSelector (see above)',
};

/**
 * The unmounted exemptions above hold only while nothing mounts them: a use outside these
 * files fails the last test, so the component is translated before it reaches a screen.
 */
const UNMOUNTED: Record<string, string[]> = {
  NetworkSelector: [
    'components/features/Header/NetworkSelector.tsx',
    'components/features/Header/index.ts',
  ],
  chainToNetwork: ['utils/wallet.tsx'],
};

/** Single strings that are deliberate in one file. */
const ALLOWED_TEXT: Record<string, { text: string[]; reason: string }> = {
  'components/ui/ErrorBoundary.tsx': {
    text: ['Technical details', 'Error ID:'],
    reason: 'shown only in development builds',
  },
  'components/features/Header/HeaderLogo.tsx': {
    text: ['NOROSI'],
    reason: 'the brand name',
  },
  'components/features/map/MapAttribution.tsx': {
    text: ['OpenStreetMap', 'contributors ©', 'CARTO'],
    reason: 'the map data licence notice, kept as the licences word it',
  },
  // The rest of ARView8 is the live /ar view when the 8th Wall engine is on, so only the
  // flag-off notice is listed, not the file.
  'components/features/ar8/ARView8.tsx': {
    text: [
      '/ar8 — 8th Wall Sky Effects PoC',
      'The 8th Wall engine is disabled. Set',
      'NEXT_PUBLIC_AR_ENGINE=8thwall',
      'at build time to boot the self-hosted engine and composite Norosi into the real sky.',
      'See packages/frontend/ar8/README.md',
    ],
    reason: 'developer notice shown only when the 8th Wall engine is off (/ar8)',
  },
};

const LETTER = /\p{L}/u;
/** Named JSX character references that stand for symbols or spaces, not letters. */
const SYMBOL_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  times: '×',
  hellip: '…',
  middot: '·',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  rarr: '→',
  larr: '←',
  copy: '©',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Decodes numeric references and the symbol names above; other names stay (and count). */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z][a-z\d]*));/gi,
    (match, dec?: string, hex?: string, name?: string) =>
      dec
        ? String.fromCodePoint(Number(dec))
        : hex
          ? String.fromCodePoint(parseInt(hex, 16))
          : (SYMBOL_ENTITIES[name ?? ''] ?? match),
  );
}

/** The static text of a string or template literal, or null for anything else. */
function staticText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ');
  }
  return null;
}

/**
 * Literals that end up rendered: the expression itself, a branch of ?:, &&, || or ??, a
 * piece of a + concatenation, an array element or a template substitution.
 */
function renderedLiterals(node: ts.Expression | undefined, out: string[]): void {
  if (!node) return;
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    return renderedLiterals(node.expression, out);
  }
  if (ts.isArrayLiteralExpression(node)) {
    node.elements.forEach((element) => renderedLiterals(element, out));
    return;
  }
  if (ts.isTemplateExpression(node)) {
    node.templateSpans.forEach((span) => renderedLiterals(span.expression, out));
  }
  if (ts.isConditionalExpression(node)) {
    renderedLiterals(node.whenTrue, out);
    renderedLiterals(node.whenFalse, out);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return renderedLiterals(node.right, out);
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken ||
      op === ts.SyntaxKind.PlusToken
    ) {
      renderedLiterals(node.left, out);
      renderedLiterals(node.right, out);
      return;
    }
  }
  const text = staticText(node);
  if (text !== null) out.push(text);
}

/** Native input types whose value the visitor never reads (a token, a checkbox's value). */
const UNSEEN_VALUE_INPUTS = ['hidden', 'checkbox', 'radio', 'range', 'color', 'file', 'image'];

/**
 * Whether an attribute's value reaches the visitor: the announced attributes, `children`,
 * and on native elements an `<option>`/`<optgroup>`/`<track>` label or the `value` /
 * `defaultValue` of a `<textarea>` or of an `<input>` that shows it (text fields, buttons).
 */
function isShownAttribute(attribute: ts.JsxAttribute, file: ts.SourceFile): boolean {
  const name = attribute.name.getText(file);
  if (ANNOUNCED_ATTRIBUTES.has(name) || name === 'children') return true;
  const element = attribute.parent.parent; // JsxAttributes → opening/self-closing element
  const tag = element.tagName.getText(file);
  if (name === 'label') return ['option', 'optgroup', 'track'].includes(tag);
  if (name !== 'value' && name !== 'defaultValue') return false;
  if (tag === 'textarea') return true;
  if (tag !== 'input') return false;
  const type = element.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === 'type',
  )?.initializer;
  // No type is a text field; a computed type might be any of them, so it counts as shown.
  return !(type && ts.isStringLiteral(type) && UNSEEN_VALUE_INPUTS.includes(type.text));
}

/** `line: text` for every hardcoded piece of text in a TSX source. */
function findHardcodedText(source: string, fileName = 'file.tsx'): string[] {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  // JSX decodes character references in its text and attribute strings only; a JavaScript
  // string such as {'&times;'} renders as written.
  const report = (node: ts.Node, text: string, jsxReferences = false) => {
    const shown = jsxReferences ? decodeEntities(text) : text;
    const trimmed = shown.replace(/\s+/g, ' ').trim();
    if (LETTER.test(trimmed)) {
      found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${trimmed}`);
    }
  };
  const visit = (node: ts.Node): void => {
    // CSS and script bodies (styled-jsx, inline scripts) are code, not copy.
    if (
      ts.isJsxElement(node) &&
      ['style', 'script'].includes(node.openingElement.tagName.getText(file))
    ) {
      return;
    }
    if (ts.isJsxText(node)) {
      report(node, node.text, true);
    } else if (
      ts.isJsxExpression(node) &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ) {
      const texts: string[] = [];
      renderedLiterals(node.expression, texts);
      texts.forEach((text) => report(node, text));
    } else if (ts.isJsxAttribute(node) && isShownAttribute(node, file)) {
      const value = node.initializer;
      if (value && ts.isStringLiteral(value)) {
        report(node, value.text, true);
      } else if (value && ts.isJsxExpression(value)) {
        const texts: string[] = [];
        renderedLiterals(value.expression, texts);
        texts.forEach((text) => report(node, text));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Application source files under dir (tests and mocks excluded). */
function applicationFiles(dir: string, extension: RegExp, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__' || entry === '__mocks__') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) applicationFiles(path, extension, acc);
    else if (extension.test(entry) && !/\.test\.tsx?$/.test(entry)) acc.push(path);
  }
  return acc;
}

const applicationTsx = (dir: string) => applicationFiles(dir, /\.tsx$/);
const srcPath = (path: string) => relative(SRC, path).split('\\').join('/');

describe('no hardcoded user-facing text in TSX', () => {
  it('finds JSX text, rendered literals and announced attributes, and nothing else', () => {
    const source = `
      export const A = ({ ok, n }) => (
        <div title="Map view" aria-label={ok ? 'Open' : 'Closed'}>
          <p>Hello</p>
          <p>{'Hi'}</p>
          <p>{ok && \`\${n} items\`}</p>
          <p>{'Hello ' + n}</p>
          <p>{['Hi there', n]}</p>
          <p>{\`\${ok ? 'Yes' : 'No'}\`}</p>
          <span>&times;&nbsp;&#8230;</span>
          <p>{'Typed' as const}</p>
          <div children="Kids" />
          <input type="submit" value="Save" />
          <input value="draft" />
          <textarea defaultValue="Describe the issue" />
          <input type="hidden" value="token" />
          <input type="checkbox" value="on" />
          <option label="English" />
          <span>&#72;&Aacute;</span>
          <p>{'&times;'}</p>
          <style jsx>{\`.map { color: red; }\`}</style>
          <p>こんにちは</p>
          <p>{t('key')}</p>
          <p>{n} / {n} →</p>
          <img alt={label} className="text-sm" data-testid="x" />
        </div>
      );`;
    expect(findHardcodedText(source)).toEqual([
      '3: Map view',
      '3: Open',
      '3: Closed',
      '4: Hello',
      '5: Hi',
      '6: items',
      '7: Hello',
      '8: Hi there',
      '9: Yes',
      '9: No',
      '11: Typed',
      '12: Kids',
      '13: Save',
      '14: draft',
      '15: Describe the issue',
      '18: English',
      '19: H&Aacute;',
      '20: &times;',
      '22: こんにちは',
    ]);
  });

  it('every application TSX file takes its text from the catalogs', () => {
    const offenders = applicationTsx(SRC).flatMap((path) => {
      const name = srcPath(path);
      if (name in EXEMPT_FILES) return [];
      const allowed = ALLOWED_TEXT[name]?.text ?? [];
      return findHardcodedText(readFileSync(path, 'utf8'), name)
        .filter((hit) => !allowed.includes(hit.slice(hit.indexOf(': ') + 2)))
        .map((hit) => `${name}:${hit}`);
    });

    expect(offenders).toEqual([]);
  });

  it('allows only strings that are still in their file', () => {
    const stale = Object.entries(ALLOWED_TEXT).flatMap(([name, { text }]) => {
      const found = new Set(
        findHardcodedText(readFileSync(join(SRC, name), 'utf8'), name).map((hit) =>
          hit.slice(hit.indexOf(': ') + 2),
        ),
      );
      return text.filter((allowed) => !found.has(allowed)).map((allowed) => `${name}: ${allowed}`);
    });
    expect(stale).toEqual([]);
  });

  it('lists only files that exist, so a moved file is checked again', () => {
    const files = new Set(applicationTsx(SRC).map(srcPath));
    expect(
      [...Object.keys(EXEMPT_FILES), ...Object.keys(ALLOWED_TEXT)].filter((f) => !files.has(f)),
    ).toEqual([]);
  });

  it('keeps the exempt, unmounted components unmounted', () => {
    const uses = applicationFiles(SRC, /\.tsx?$/).flatMap((path) => {
      const name = srcPath(path);
      const code = readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      return Object.entries(UNMOUNTED)
        .filter(
          ([symbol, owners]) => !owners.includes(name) && new RegExp(`\\b${symbol}\\b`).test(code),
        )
        .map(([symbol]) => `${name} uses ${symbol}: translate it, then remove its exemption`);
    });
    expect(uses).toEqual([]);
  });
});
