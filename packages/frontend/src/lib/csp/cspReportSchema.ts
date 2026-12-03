/**
 * Parser for CSP violation reports. Browsers send one of two shapes depending
 * on which CSP report directive triggered the delivery:
 *
 *   - Legacy (`report-uri` directive):
 *     POST application/csp-report
 *     { "csp-report": { "blocked-uri": "...", "violated-directive": "...", ... } }
 *
 *   - Modern Reporting API (`report-to` directive + Reporting-Endpoints):
 *     POST application/reports+json
 *     [ { "type": "csp-violation", "url": "...", "body": { "blockedURL": "...", ... } }, ... ]
 *
 * Returns a normalised `NormalisedCspReport[]` so the route handler is shape-agnostic.
 *
 * Privacy-preserving by construction: we deliberately do NOT propagate the
 * `script-sample` / `original-policy` / `referrer` fields. They tend to carry
 * raw page state and can include user-controlled content (Issue #137).
 *
 * Pure module, no side effects.
 */

export interface NormalisedCspReport {
  /** The directive that fired, e.g. `script-src-elem`. Falls back to `violated-directive` from the legacy shape. */
  effectiveDirective: string;
  /** Legacy alias for `effectiveDirective`. */
  violatedDirective: string;
  /** The resource the browser blocked, or a CSP keyword (`inline`, `eval`, ...). */
  blockedUri: string;
  /** Page URL where the violation occurred. May be omitted. */
  documentUri?: string;
  /** Browser-supplied source-file pointer. May be omitted. */
  sourceFile?: string;
  /** Line / column inside `sourceFile`. May be omitted. */
  lineNumber?: number;
  columnNumber?: number;
  /** `enforce` or `report`. Defaults to `report` if the browser does not say. */
  disposition: 'enforce' | 'report';
}

interface LegacyEnvelope {
  'csp-report': {
    'effective-directive'?: unknown;
    'violated-directive'?: unknown;
    'blocked-uri'?: unknown;
    'document-uri'?: unknown;
    'source-file'?: unknown;
    'line-number'?: unknown;
    'column-number'?: unknown;
    disposition?: unknown;
  };
}

interface ModernReport {
  type?: unknown;
  age?: unknown;
  url?: unknown;
  user_agent?: unknown;
  body?: {
    effectiveDirective?: unknown;
    violatedDirective?: unknown;
    blockedURL?: unknown;
    documentURL?: unknown;
    sourceFile?: unknown;
    lineNumber?: unknown;
    columnNumber?: unknown;
    disposition?: unknown;
  };
}

const MAX_FIELD_LEN = 2048;

function clampString(s: unknown): string | undefined {
  return typeof s === 'string' ? s.slice(0, MAX_FIELD_LEN) : undefined;
}

function clampNumber(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function clampDisposition(d: unknown): 'enforce' | 'report' {
  return d === 'enforce' ? 'enforce' : 'report';
}

function parseModernReport(item: unknown): NormalisedCspReport | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as ModernReport;
  if (r.type !== 'csp-violation' || !r.body || typeof r.body !== 'object') return null;
  const b = r.body;
  const effective =
    clampString(b.effectiveDirective) ?? clampString(b.violatedDirective) ?? 'unknown';
  const violated = clampString(b.violatedDirective) ?? effective;
  const blocked = clampString(b.blockedURL) ?? 'unknown';
  return {
    effectiveDirective: effective,
    violatedDirective: violated,
    blockedUri: blocked,
    documentUri: clampString(b.documentURL),
    sourceFile: clampString(b.sourceFile),
    lineNumber: clampNumber(b.lineNumber),
    columnNumber: clampNumber(b.columnNumber),
    disposition: clampDisposition(b.disposition),
  };
}

function parseLegacyEnvelope(raw: unknown): NormalisedCspReport | null {
  if (!raw || typeof raw !== 'object' || !('csp-report' in raw)) return null;
  const r = (raw as LegacyEnvelope)['csp-report'];
  if (!r || typeof r !== 'object') return null;
  const effective =
    clampString(r['effective-directive']) ?? clampString(r['violated-directive']) ?? 'unknown';
  const violated = clampString(r['violated-directive']) ?? effective;
  const blocked = clampString(r['blocked-uri']) ?? 'unknown';
  return {
    effectiveDirective: effective,
    violatedDirective: violated,
    blockedUri: blocked,
    documentUri: clampString(r['document-uri']),
    sourceFile: clampString(r['source-file']),
    lineNumber: clampNumber(r['line-number']),
    columnNumber: clampNumber(r['column-number']),
    disposition: clampDisposition(r.disposition),
  };
}

/**
 * Parse a raw CSP report POST body into a normalised list. Returns `[]` for
 * any shape the parser does not recognise — never throws.
 */
export function parseCspReport(raw: unknown): NormalisedCspReport[] {
  if (Array.isArray(raw)) {
    const out: NormalisedCspReport[] = [];
    for (const item of raw) {
      const r = parseModernReport(item);
      if (r) out.push(r);
    }
    return out;
  }
  const legacy = parseLegacyEnvelope(raw);
  return legacy ? [legacy] : [];
}

export { MAX_FIELD_LEN };
