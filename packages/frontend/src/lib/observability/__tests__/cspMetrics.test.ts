import {
  classifyBlockedUri,
  classifyDirective,
  classifyMode,
  emitCspViolation,
} from '../cspMetrics';

describe('cspMetrics', () => {
  const originalStage = process.env.STAGE;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    if (originalStage === undefined) {
      delete process.env.STAGE;
    } else {
      process.env.STAGE = originalStage;
    }
  });

  // --------------------------------------------------------------- classifyMode
  describe('classifyMode', () => {
    it.each(['report-only', 'enforce'] as const)('passes %s through', (mode) => {
      expect(classifyMode(mode)).toBe(mode);
    });
    it.each([null, undefined, '', 'ENFORCE', 'something-else', 42, {}])(
      'clamps unknown value %p to report-only',
      (raw) => {
        expect(classifyMode(raw)).toBe('report-only');
      },
    );
  });

  // ---------------------------------------------------------- classifyDirective
  describe('classifyDirective', () => {
    it.each(['script-src', 'connect-src', 'img-src'])('keeps %s', (d) => {
      expect(classifyDirective(d)).toBe(d);
    });
    it('lowercases known directives', () => {
      expect(classifyDirective('SCRIPT-SRC')).toBe('script-src');
    });
    it.each(['', 'not-a-directive', 'x'.repeat(500)])('maps unknown %p to unknown', (raw) => {
      expect(classifyDirective(raw)).toBe('unknown');
    });
    it.each([null, undefined, 42, {}])('returns unknown for non-string %p', (raw) => {
      expect(classifyDirective(raw)).toBe('unknown');
    });
  });

  // --------------------------------------------------------- classifyBlockedUri
  describe('classifyBlockedUri', () => {
    it.each(['inline', 'eval', 'data', 'blob'] as const)(
      'preserves the bare CSP keyword token %s (Safari shape)',
      (k) => {
        expect(classifyBlockedUri(k)).toEqual({ bucket: k });
      },
    );

    it.each([
      ['data:', 'data'],
      ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAA', 'data'],
      ['blob:', 'blob'],
      ['blob:https://example.com/12345678-90ab-cdef-1234-567890abcdef', 'blob'],
    ])(
      'projects the scheme-prefixed form %s to the %s bucket (Chromium/Firefox shape)',
      (input, expectedBucket) => {
        // Critically, no `host` field is populated — we don't want to leak the
        // payload portion of a data: URI or the inner origin of a blob: URL
        // into the EMF log.
        expect(classifyBlockedUri(input)).toEqual({ bucket: expectedBucket });
      },
    );

    it('strips path, query, and fragment to host only', () => {
      expect(classifyBlockedUri('https://evil.example/p?token=secret#frag')).toEqual({
        bucket: 'external',
        host: 'evil.example',
      });
    });

    it('strips userinfo (user:pass@) from URLs', () => {
      // PII redaction (Issue #137 requirement).
      const result = classifyBlockedUri('https://user:pass@host.example/x');
      expect(result.bucket).toBe('external');
      expect(result.host).toBe('host.example');
      // Make absolutely sure user / pass do not leak through:
      expect(result.host).not.toContain('user');
      expect(result.host).not.toContain('pass');
    });

    it.each([
      ['https://relay.walletconnect.com/foo', 'wallet'],
      ['https://verify.walletconnect.org/iframe', 'wallet'],
      ['https://keys.coinbase.com/x', 'wallet'],
      ['https://www.googletagmanager.com/gtm.js', 'analytics'],
      ['https://region1.google-analytics.com/g', 'analytics'],
      ['https://polygon-amoy.g.alchemy.com/v2/key', 'rpc'],
      ['https://polygon-amoy-bor-rpc.publicnode.com', 'rpc'],
      // Retired in 2026-07 and no longer allowed: a stray request is still an RPC report.
      ['https://rpc-amoy.polygon.technology', 'rpc'],
      ['https://polygon-rpc.com', 'rpc'],
      ['https://tiles.openfreemap.org/styles/positron', 'map'],
      ['https://basemaps.cartocdn.com/x', 'map'],
      ['https://api.studio.thegraph.com/x', 'thegraph'],
    ])('categorises %s as %s', (url, expectedBucket) => {
      expect(classifyBlockedUri(url).bucket).toBe(expectedBucket);
    });

    it.each([
      'https://api.open-meteo.com/v1/elevation',
      'https://cyberjapandata2.gsi.go.jp/x',
      'https://api.opentopodata.org/v1/x',
    ])('flags Issue #61 boundary host %s as forbidden', (url) => {
      expect(classifyBlockedUri(url).bucket).toBe('forbidden');
    });

    it('clamps very long hosts to 256 chars', () => {
      const longSub = 'a'.repeat(300);
      const url = `https://${longSub}.example/x`;
      const { host } = classifyBlockedUri(url);
      expect(host?.length).toBeLessThanOrEqual(256);
    });

    it.each([null, undefined, '', 'not-a-url', 42, {}])(
      'returns { bucket: unknown } for invalid input %p',
      (raw) => {
        expect(classifyBlockedUri(raw as unknown)).toEqual({ bucket: 'unknown' });
      },
    );
  });

  // -------------------------------------------------------------- emitCspViolation
  describe('emitCspViolation', () => {
    it('emits a well-formed EMF payload with Stage and Mode dimensions only', () => {
      process.env.STAGE = 'production';
      emitCspViolation({
        mode: 'report-only',
        directive: 'connect-src',
        blockedUri: 'https://evil.example/x',
      });

      expect(logSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);

      expect(payload._aws.CloudWatchMetrics[0].Namespace).toBe('NOROSI/CSP');
      expect(payload._aws.CloudWatchMetrics[0].Dimensions).toEqual([['Stage', 'Mode']]);
      expect(payload._aws.CloudWatchMetrics[0].Metrics).toEqual([
        { Name: 'CspViolation', Unit: 'Count' },
      ]);
      expect(typeof payload._aws.Timestamp).toBe('number');

      expect(payload.Stage).toBe('production');
      expect(payload.Mode).toBe('report-only');
      expect(payload.Directive).toBe('connect-src');
      expect(payload.BlockedHostBucket).toBe('external');
      expect(payload.BlockedHost).toBe('evil.example');
      expect(payload.CspViolation).toBe(1);
      expect(payload.level).toBe('warn');
    });

    it('falls back to Stage="unknown" when STAGE env var is not set', () => {
      delete process.env.STAGE;
      emitCspViolation({ mode: 'report-only', directive: 'img-src', blockedUri: 'inline' });
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.Stage).toBe('unknown');
    });

    it('omits BlockedHost field for keyword blocked-uri (inline, eval, data, blob)', () => {
      emitCspViolation({ mode: 'report-only', directive: 'script-src', blockedUri: 'eval' });
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.BlockedHostBucket).toBe('eval');
      expect(payload).not.toHaveProperty('BlockedHost');
    });

    it('clamps unknown mode strings to report-only', () => {
      emitCspViolation({
        mode: 'something-bogus',
        directive: 'script-src',
        blockedUri: 'https://x.example/',
      });
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.Mode).toBe('report-only');
    });

    it('clamps unknown directive to unknown', () => {
      emitCspViolation({
        mode: 'report-only',
        directive: 'evil-directive',
        blockedUri: 'https://x.example/',
      });
      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.Directive).toBe('unknown');
    });

    // ----------------------------------------------- PII redaction (Issue #137)
    it('does not leak path, query, fragment, or userinfo from blockedUri', () => {
      emitCspViolation({
        mode: 'report-only',
        directive: 'connect-src',
        blockedUri: 'https://user:pass@evil.example/path/p?token=secret&foo=bar#frag',
      });
      const raw = logSpy.mock.calls[0][0] as string;
      // None of the path / query / fragment / userinfo literals should survive.
      expect(raw).not.toContain('token=');
      expect(raw).not.toContain('secret');
      expect(raw).not.toContain('user:pass');
      expect(raw).not.toContain('/path');
      expect(raw).not.toContain('#frag');
      expect(raw).not.toContain('?foo');
      // ...only the host does.
      const payload = JSON.parse(raw);
      expect(payload.BlockedHost).toBe('evil.example');
    });
  });
});
