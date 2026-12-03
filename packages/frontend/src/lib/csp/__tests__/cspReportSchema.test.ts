import { MAX_FIELD_LEN, parseCspReport } from '../cspReportSchema';

describe('parseCspReport', () => {
  describe('legacy envelope (application/csp-report)', () => {
    it('parses a typical browser POST', () => {
      const body = {
        'csp-report': {
          'effective-directive': 'script-src',
          'violated-directive': 'script-src',
          'blocked-uri': 'https://evil.example/x',
          'document-uri': 'https://norosi.xyz/',
          'source-file': 'https://norosi.xyz/main.js',
          'line-number': 10,
          'column-number': 5,
          disposition: 'report',
        },
      };
      expect(parseCspReport(body)).toEqual([
        {
          effectiveDirective: 'script-src',
          violatedDirective: 'script-src',
          blockedUri: 'https://evil.example/x',
          documentUri: 'https://norosi.xyz/',
          sourceFile: 'https://norosi.xyz/main.js',
          lineNumber: 10,
          columnNumber: 5,
          disposition: 'report',
        },
      ]);
    });

    it('falls back to violated-directive when effective-directive is missing', () => {
      const body = {
        'csp-report': {
          'violated-directive': 'connect-src',
          'blocked-uri': 'https://x.example/',
        },
      };
      const [r] = parseCspReport(body);
      expect(r.effectiveDirective).toBe('connect-src');
      expect(r.violatedDirective).toBe('connect-src');
    });

    it('defaults disposition to "report" when missing or invalid', () => {
      expect(
        parseCspReport({
          'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'inline' },
        })[0].disposition,
      ).toBe('report');
      expect(
        parseCspReport({
          'csp-report': {
            'effective-directive': 'img-src',
            'blocked-uri': 'inline',
            disposition: 'bogus',
          },
        })[0].disposition,
      ).toBe('report');
    });

    it('preserves disposition="enforce" when sent', () => {
      expect(
        parseCspReport({
          'csp-report': {
            'effective-directive': 'img-src',
            'blocked-uri': 'inline',
            disposition: 'enforce',
          },
        })[0].disposition,
      ).toBe('enforce');
    });

    it('clamps long strings to MAX_FIELD_LEN', () => {
      const longUri = 'https://evil.example/' + 'a'.repeat(10_000);
      const [r] = parseCspReport({
        'csp-report': { 'blocked-uri': longUri, 'effective-directive': 'connect-src' },
      });
      expect(r.blockedUri.length).toBeLessThanOrEqual(MAX_FIELD_LEN);
    });

    it('drops non-finite numbers', () => {
      const [r] = parseCspReport({
        'csp-report': {
          'blocked-uri': 'inline',
          'effective-directive': 'script-src',
          'line-number': NaN,
          'column-number': Infinity,
        },
      });
      expect(r.lineNumber).toBeUndefined();
      expect(r.columnNumber).toBeUndefined();
    });
  });

  describe('modern Reporting API (application/reports+json)', () => {
    it('parses a single csp-violation entry', () => {
      const body = [
        {
          type: 'csp-violation',
          age: 0,
          url: 'https://norosi.xyz/',
          user_agent: 'Mozilla/5.0',
          body: {
            effectiveDirective: 'connect-src',
            violatedDirective: 'connect-src',
            blockedURL: 'https://evil.example/x',
            documentURL: 'https://norosi.xyz/',
            disposition: 'enforce',
          },
        },
      ];
      expect(parseCspReport(body)).toEqual([
        {
          effectiveDirective: 'connect-src',
          violatedDirective: 'connect-src',
          blockedUri: 'https://evil.example/x',
          documentUri: 'https://norosi.xyz/',
          sourceFile: undefined,
          lineNumber: undefined,
          columnNumber: undefined,
          disposition: 'enforce',
        },
      ]);
    });

    it('filters out array entries whose type is not csp-violation', () => {
      const body = [
        { type: 'network-error', body: { phase: 'connection' } },
        {
          type: 'csp-violation',
          body: { effectiveDirective: 'img-src', blockedURL: 'data:' },
        },
        { type: 'deprecation', body: {} },
      ];
      expect(parseCspReport(body)).toHaveLength(1);
      expect(parseCspReport(body)[0].effectiveDirective).toBe('img-src');
    });

    it('handles a batch of multiple csp-violation reports', () => {
      const body = [
        { type: 'csp-violation', body: { effectiveDirective: 'script-src', blockedURL: 'inline' } },
        {
          type: 'csp-violation',
          body: { effectiveDirective: 'img-src', blockedURL: 'https://x.example/' },
        },
      ];
      expect(parseCspReport(body)).toHaveLength(2);
    });

    it('skips entries with null / non-object bodies', () => {
      expect(parseCspReport([{ type: 'csp-violation', body: null }])).toEqual([]);
      expect(parseCspReport([{ type: 'csp-violation' }])).toEqual([]);
      expect(parseCspReport([null, undefined, 'x', 42])).toEqual([]);
    });
  });

  describe('does not propagate PII-bearing fields (Issue #137)', () => {
    it('does not include script-sample / original-policy / referrer on the normalised output', () => {
      const legacy = {
        'csp-report': {
          'effective-directive': 'script-src',
          'blocked-uri': 'https://x.example/',
          'script-sample': 'document.cookie',
          'original-policy': "default-src 'self'; ...",
          referrer: 'https://google.com/q?secret=xxx',
        },
      };
      const [r] = parseCspReport(legacy);
      const keys = Object.keys(r);
      expect(keys).not.toContain('script-sample');
      expect(keys).not.toContain('scriptSample');
      expect(keys).not.toContain('original-policy');
      expect(keys).not.toContain('originalPolicy');
      expect(keys).not.toContain('referrer');
      // Spot-check the JSON shape too.
      const json = JSON.stringify(r);
      expect(json).not.toContain('document.cookie');
      expect(json).not.toContain('secret=xxx');
    });

    it('does the same for modern Reporting API entries', () => {
      const modern = [
        {
          type: 'csp-violation',
          body: {
            effectiveDirective: 'connect-src',
            blockedURL: 'https://x.example/',
            sample: 'fetch(/* leaked */)',
            originalPolicy: "default-src 'self'",
            referrer: 'https://google.com/q?leak=1',
          },
        },
      ];
      const [r] = parseCspReport(modern);
      const json = JSON.stringify(r);
      expect(json).not.toContain('fetch(/* leaked */)');
      expect(json).not.toContain('leak=1');
    });
  });

  describe('unknown / empty shapes', () => {
    it.each([null, undefined, '', 0, false, {}, { foo: 'bar' }, [], ['x']])(
      'returns [] for %p',
      (raw) => {
        expect(parseCspReport(raw as unknown)).toEqual([]);
      },
    );
  });
});
