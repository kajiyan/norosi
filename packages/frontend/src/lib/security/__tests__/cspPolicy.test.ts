import {
  CSP_HEADER_VALUE,
  CSP_HEADER_VALUE_AR8,
  CSP_HEADER_VALUE_AR8_RO_OVERRIDE,
  CSP_REPORT_GROUP,
  CSP_REPORT_PATH,
  FORBIDDEN_CONNECT_HOSTS,
  REPORTING_ENDPOINTS_HEADER_VALUE,
} from '../cspPolicy';

const getDirectiveSources = (policy: string, directive: string): string[] => {
  const value = policy.split('; ').find((candidate) => candidate.startsWith(`${directive} `));
  return value?.split(' ').slice(1) ?? [];
};

describe('cspPolicy constants', () => {
  describe('FORBIDDEN_CONNECT_HOSTS guard (Issue #61 privacy boundary)', () => {
    it.each(FORBIDDEN_CONNECT_HOSTS)(
      'CSP_HEADER_VALUE does not mention forbidden host %s',
      (host) => {
        expect(CSP_HEADER_VALUE).not.toContain(host);
      },
    );
  });

  describe('required hosts present (regression guards)', () => {
    it.each([
      '*.walletconnect.com',
      'wss://*.walletconnect.com',
      'api.studio.thegraph.com',
      '*.alchemy.com',
      '*.coinbase.com',
      'www.googletagmanager.com',
      'tiles.openfreemap.org',
      '*.basemaps.cartocdn.com',
      'verify.walletconnect.com',
    ])('CSP_HEADER_VALUE contains %s', (host) => {
      expect(CSP_HEADER_VALUE).toContain(host);
    });

    it.each([
      ['global Report-Only', CSP_HEADER_VALUE],
      ['/ar enforcing', CSP_HEADER_VALUE_AR8],
    ])('%s connect-src allows the exact MetaMask SDK WebSocket relay once', (_name, policy) => {
      const connectSources = getDirectiveSources(policy, 'connect-src');
      expect(
        connectSources.filter((source) => source === 'wss://metamask-sdk.api.cx.metamask.io'),
      ).toHaveLength(1);
      expect(connectSources).not.toContain('https://metamask-sdk.api.cx.metamask.io');
    });
  });

  describe('required directives', () => {
    it.each([
      'default-src',
      'script-src',
      'style-src',
      'img-src',
      'connect-src',
      'frame-src',
      'worker-src',
      'object-src',
      'base-uri',
    ])('contains %s directive', (directive) => {
      expect(CSP_HEADER_VALUE).toMatch(new RegExp(`(^|; )${directive} `));
    });

    it('contains both report-uri and report-to for browser-rollout coverage', () => {
      expect(CSP_HEADER_VALUE).toContain(`report-uri ${CSP_REPORT_PATH}`);
      expect(CSP_HEADER_VALUE).toContain(`report-to ${CSP_REPORT_GROUP}`);
    });

    it('does not include unwanted directives', () => {
      // Dead config from earlier policy — should not regress.
      expect(CSP_HEADER_VALUE).not.toContain('*.tile.openstreetmap.org');
    });
  });

  describe('REPORTING_ENDPOINTS_HEADER_VALUE', () => {
    it('matches the Reporting API syntax with the named group', () => {
      expect(REPORTING_ENDPOINTS_HEADER_VALUE).toBe(`default="/api/csp-report"`);
    });

    it('uses the same path the CSP report-uri directive references', () => {
      expect(REPORTING_ENDPOINTS_HEADER_VALUE).toContain(CSP_REPORT_PATH);
    });
  });

  describe('object-src and base-uri lockdown', () => {
    it("sets object-src 'none'", () => {
      expect(CSP_HEADER_VALUE).toContain("object-src 'none'");
    });
    it("sets base-uri 'self'", () => {
      expect(CSP_HEADER_VALUE).toContain("base-uri 'self'");
    });
  });

  describe('CSP_HEADER_VALUE_AR8 (route-scoped /ar8 policy)', () => {
    it.each(FORBIDDEN_CONNECT_HOSTS)('does not mention forbidden host %s', (host) => {
      expect(CSP_HEADER_VALUE_AR8).not.toContain(host);
    });

    it.each([
      'default-src',
      'script-src',
      'style-src',
      'img-src',
      'font-src',
      'connect-src',
      'frame-src',
      'worker-src',
      'object-src',
      'base-uri',
    ])('contains %s directive', (directive) => {
      expect(CSP_HEADER_VALUE_AR8).toMatch(new RegExp(`(^|; )${directive} `));
    });

    it("adds the engine deltas vs the global policy ('wasm-unsafe-eval' + connect-src data:)", () => {
      expect(CSP_HEADER_VALUE_AR8).toContain("'wasm-unsafe-eval'");
      // Both deltas are kept OFF the global policy so unrelated routes don't gain them.
      expect(CSP_HEADER_VALUE).not.toContain("'wasm-unsafe-eval'");
      // The engine fetches its WASM as a data: URI (confirmed on-device at Gate 1);
      // allow it in /ar8's connect-src only — NOT in the global connect-src.
      expect(CSP_HEADER_VALUE_AR8).toMatch(/connect-src[^;]*\bdata:/);
      expect(CSP_HEADER_VALUE).not.toMatch(/connect-src[^;]*\bdata:/);
    });

    it('is a SUPERSET of the global policy (/ar8 renders the same chrome + GTM + wallet)', () => {
      // `/ar8` renders the same `ClientLayout` (header + bottom-bar wallet/mint)
      // and the global GTM bootstrap, so the AR8 policy must keep those hosts or
      // it would spew Report-Only violations (and break under enforcement).
      for (const host of [
        'www.googletagmanager.com',
        '*.walletconnect.com',
        'wss://*.walletconnect.com',
        'api.studio.thegraph.com',
        '*.coinbase.com',
        'tiles.openfreemap.org',
        'verify.walletconnect.com',
      ]) {
        expect(CSP_HEADER_VALUE_AR8).toContain(host);
      }
    });

    it('keeps object-src / base-uri locked down', () => {
      expect(CSP_HEADER_VALUE_AR8).toContain("object-src 'none'");
      expect(CSP_HEADER_VALUE_AR8).toContain("base-uri 'self'");
    });

    it('ships both report-uri and report-to', () => {
      expect(CSP_HEADER_VALUE_AR8).toContain(`report-uri ${CSP_REPORT_PATH}`);
      expect(CSP_HEADER_VALUE_AR8).toContain(`report-to ${CSP_REPORT_GROUP}`);
    });
  });
});

describe('CSP_HEADER_VALUE_AR8_RO_OVERRIDE (the /ar8 Report-Only override)', () => {
  it('carries the AR8 policy markers (it must actually override the global RO)', () => {
    expect(CSP_HEADER_VALUE_AR8_RO_OVERRIDE).toContain("'wasm-unsafe-eval'");
    expect(CSP_HEADER_VALUE_AR8_RO_OVERRIDE).toContain('data:');
  });

  it('is REPORTING-STRIPPED so a blocked /ar8 resource reports exactly once (via enforcement)', () => {
    expect(CSP_HEADER_VALUE_AR8_RO_OVERRIDE).not.toContain('report-uri');
    expect(CSP_HEADER_VALUE_AR8_RO_OVERRIDE).not.toContain('report-to');
  });

  it('otherwise matches the enforcing AR8 policy directive-for-directive', () => {
    const strip = (v: string) =>
      v
        .split('; ')
        .filter((d) => !d.startsWith('report-uri') && !d.startsWith('report-to'))
        .join('; ');
    expect(CSP_HEADER_VALUE_AR8_RO_OVERRIDE).toBe(strip(CSP_HEADER_VALUE_AR8));
  });
});
