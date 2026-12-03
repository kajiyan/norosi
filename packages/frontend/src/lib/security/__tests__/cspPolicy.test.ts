import {
  CSP_HEADER_VALUE,
  CSP_REPORT_GROUP,
  CSP_REPORT_PATH,
  FORBIDDEN_CONNECT_HOSTS,
  REPORTING_ENDPOINTS_HEADER_VALUE,
} from '../cspPolicy';
import { PUBLIC_RPC_URLS, getChain } from '@/lib/chain/chainUtils';

const getDirectiveSources = (policy: string, directive: string): string[] => {
  const value = policy.split('; ').find((candidate) => candidate.startsWith(`${directive} `));
  return value?.split(' ').slice(1) ?? [];
};

describe('cspPolicy constants', () => {
  describe('FORBIDDEN_CONNECT_HOSTS guard (Issue #61 / #438 privacy boundary)', () => {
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

    it('connect-src allows the exact MetaMask SDK WebSocket relay once', () => {
      const connectSources = getDirectiveSources(CSP_HEADER_VALUE, 'connect-src');
      expect(
        connectSources.filter((source) => source === 'wss://metamask-sdk.api.cx.metamask.io'),
      ).toHaveLength(1);
      expect(connectSources).not.toContain('https://metamask-sdk.api.cx.metamask.io');
    });

    // Issue #438: the chain's default RPC is a keyless public one (wallet add-network, and
    // reads in a local setup without an Alchemy key). FORBIDDEN_CONNECT_HOSTS keeps it out
    // of connect-src at build time; this ties that entry to the URL actually in use, so
    // swapping the public RPC without updating the forbidden list fails here.
    it.each([137, 80002] as const)(
      'chain %i: the default RPC is the keyless public one, and it is a forbidden connect host',
      (id) => {
        const url = getChain(id).rpcUrls.default.http[0];
        expect(url).toBe(PUBLIC_RPC_URLS[id]);
        const host = new URL(url).hostname;
        expect(FORBIDDEN_CONNECT_HOSTS.some((forbidden) => host.endsWith(forbidden))).toBe(true);
      },
    );
  });

  describe('required directives', () => {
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

  describe('8th Wall engine deltas live in the ONE global policy (Issue #386)', () => {
    // The former route-scoped /ar policy (PR #272) was folded into the global one so
    // every route ships identical document-scoped headers and Map ⇄ AR can be a
    // client-side navigation. These two entries are what the engine needs.
    it("allows WebAssembly via 'wasm-unsafe-eval' in script-src", () => {
      expect(getDirectiveSources(CSP_HEADER_VALUE, 'script-src')).toContain("'wasm-unsafe-eval'");
    });

    it('allows the engine data: WASM fetch in connect-src', () => {
      expect(getDirectiveSources(CSP_HEADER_VALUE, 'connect-src')).toContain('data:');
    });

    it('keeps blob: workers allowed (the engine spawns them)', () => {
      expect(getDirectiveSources(CSP_HEADER_VALUE, 'worker-src')).toEqual(["'self'", 'blob:']);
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
});
