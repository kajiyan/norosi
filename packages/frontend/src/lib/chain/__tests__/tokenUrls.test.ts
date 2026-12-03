import { getActiveChainName, buildItemUrl, buildHistoryUrl } from '../tokenUrls';
import { mockEnv } from '@/test-utils/env';

const REAL = '0x1111111111111111111111111111111111111111';

describe('tokenUrls', () => {
  let restoreFns: Array<() => void>;

  beforeEach(() => {
    restoreFns = [];
  });
  afterEach(() => {
    restoreFns.forEach((fn) => fn());
  });

  function setEnv(env: Record<string, string | undefined>) {
    restoreFns.push(mockEnv(env));
  }

  describe('getActiveChainName', () => {
    it('returns the OpenSea slug for the configured chain (polygon, not display string)', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '137' });
      expect(getActiveChainName()).toBe('polygon');
      // Guard against the chainUtils.getChainName() display-string trap.
      expect(getActiveChainName()).not.toBe('Polygon Mainnet');
    });

    it('returns amoy for the Amoy chain', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '80002' });
      expect(getActiveChainName()).toBe('amoy');
    });
  });

  describe('buildItemUrl', () => {
    it('builds /item/<slug>/<env-contract>/<tokenId> on mainnet', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
      expect(buildItemUrl('123')).toBe(`/item/polygon/${REAL}/123`);
    });

    it('uses amoy on the Amoy deployment', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
      expect(buildItemUrl('7')).toBe(`/item/amoy/${REAL}/7`);
    });
  });

  describe('buildHistoryUrl', () => {
    it('appends #treeIndex when provided', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
      expect(buildHistoryUrl('5', '7')).toBe(`/history/polygon/${REAL}/5#7`);
    });

    it('treats index 0 as a real index (not falsy)', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
      expect(buildHistoryUrl('5', 0)).toBe(`/history/polygon/${REAL}/5#0`);
    });

    it('omits the fragment when treeIndex is undefined (no "#undefined")', () => {
      setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
      expect(buildHistoryUrl('5')).toBe(`/history/polygon/${REAL}/5`);
    });
  });
});
