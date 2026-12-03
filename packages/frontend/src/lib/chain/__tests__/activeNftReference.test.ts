import { resolveActiveItemNftReference } from '../activeNftReference';
import { mockEnv } from '@/test-utils/env';

// Committed Amoy constant (CONTRACT_ADDRESSES fallback) — used to verify the
// env-unset fallback path returns the committed value, not a throw.
const AMOY_COMMITTED = '0xE6039D476D85098A61Fc7aB60aB78439852C5B83';
// A syntactically valid but foreign contract address.
const FOREIGN_ADDRESS = '0x1111111111111111111111111111111111111111';
const ZERO = '0x0000000000000000000000000000000000000000';

// tokenId = quadrant·10^20 + |lat|·10^10 + |lon| (BigInt(...) — ES2017 target).
const QUADRANT = BigInt(10) ** BigInt(20);
const LAT = BigInt(10) ** BigInt(10);
const TOKYO_ID = (BigInt(35_678_900) * LAT + BigInt(139_770_000)).toString();

describe('resolveActiveItemNftReference', () => {
  const restoreFns: Array<() => void> = [];
  afterEach(() => {
    while (restoreFns.length) restoreFns.pop()!();
  });

  const useAmoyEnv = (contract: string | undefined = AMOY_COMMITTED) => {
    restoreFns.push(
      mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: contract }),
    );
  };

  describe('valid routes → canonical reference', () => {
    it('resolves an exact match with every canonical field', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, TOKYO_ID)).toEqual({
        chainId: 80002,
        hexChainId: '0x13882',
        chainSlug: 'amoy',
        chainLabel: 'Polygon Amoy',
        contractAddress: AMOY_COMMITTED,
        tokenId: TOKYO_ID,
      });
    });

    it('is case-insensitive on chain and address but outputs the canonical casing', () => {
      useAmoyEnv();
      const ref = resolveActiveItemNftReference('AMOY', AMOY_COMMITTED.toLowerCase(), TOKYO_ID);
      expect(ref).not.toBeNull();
      expect(ref!.chainSlug).toBe('amoy');
      expect(ref!.contractAddress).toBe(AMOY_COMMITTED); // active value, not the raw param
    });

    it('accepts tokenId "0" (encodeTokenId(0,0) — canonical zero)', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, '0')).not.toBeNull();
    });

    it('resolves on Polygon mainnet config', () => {
      restoreFns.push(
        mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: FOREIGN_ADDRESS }),
      );
      const ref = resolveActiveItemNftReference('polygon', FOREIGN_ADDRESS, TOKYO_ID);
      expect(ref).toMatchObject({
        chainId: 137,
        hexChainId: '0x89',
        chainSlug: 'polygon',
        chainLabel: 'Polygon Mainnet',
      });
    });
  });

  describe('user-input mismatches → null (404)', () => {
    it('rejects a non-active chain slug (active deployment is amoy)', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('polygon', AMOY_COMMITTED, TOKYO_ID)).toBeNull();
      // sepolia is rejected as NON-ACTIVE, not because it is deprecated —
      // a stage configured for sepolia would accept it.
      expect(resolveActiveItemNftReference('sepolia', AMOY_COMMITTED, TOKYO_ID)).toBeNull();
      expect(resolveActiveItemNftReference('', AMOY_COMMITTED, TOKYO_ID)).toBeNull();
    });

    it('rejects a foreign contract address (the P0 spoof vector)', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('amoy', FOREIGN_ADDRESS, TOKYO_ID)).toBeNull();
    });

    it('rejects the zero address (≠ active contract)', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('amoy', ZERO, TOKYO_ID)).toBeNull();
    });

    it('rejects non-canonical decimals: leading zeros, sign, hex, non-numeric', () => {
      useAmoyEnv();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, `0${TOKYO_ID}`)).toBeNull();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, '000')).toBeNull();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, `-${TOKYO_ID}`)).toBeNull();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, '0x1234')).toBeNull();
      expect(resolveActiveItemNftReference('amoy', AMOY_COMMITTED, 'abc')).toBeNull();
    });

    it('rejects structurally impossible token ids', () => {
      useAmoyEnv();
      // 22 digits (over MAX_TOKEN_ID_DIGITS)
      expect(
        resolveActiveItemNftReference('amoy', AMOY_COMMITTED, '1000000000000000000000'),
      ).toBeNull();
      // quadrant 4
      expect(
        resolveActiveItemNftReference('amoy', AMOY_COMMITTED, (BigInt(4) * QUADRANT).toString()),
      ).toBeNull();
      // |lat| > 90e6
      expect(
        resolveActiveItemNftReference(
          'amoy',
          AMOY_COMMITTED,
          (BigInt(90_000_001) * LAT).toString(),
        ),
      ).toBeNull();
      // sign bit set with zero magnitude (quadrant 1, |lat| = 0) — unmintable
      expect(
        resolveActiveItemNftReference(
          'amoy',
          AMOY_COMMITTED,
          (BigInt(1) * QUADRANT + BigInt(123)).toString(),
        ),
      ).toBeNull();
    });
  });

  describe('deployment misconfiguration → throw (fail-loud, never a 404)', () => {
    it('throws on a malformed contract env on ANY chain', () => {
      restoreFns.push(
        mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: '0x123' }),
      );
      expect(() => resolveActiveItemNftReference('amoy', AMOY_COMMITTED, TOKYO_ID)).toThrow(
        /Malformed/,
      );
    });

    it('throws on unset/zero env at chain 137 (the committed Polygon constant is the zero sentinel)', () => {
      restoreFns.push(
        mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: undefined }),
      );
      expect(() => resolveActiveItemNftReference('polygon', FOREIGN_ADDRESS, TOKYO_ID)).toThrow(
        /No contract address/,
      );
    });

    it('throws even when the user input would ALSO mismatch (config errors are never 404s)', () => {
      restoreFns.push(mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: ZERO }));
      expect(() => resolveActiveItemNftReference('bogus-chain', FOREIGN_ADDRESS, 'abc')).toThrow(
        /No contract address/,
      );
    });

    it('does NOT throw on unset env for Amoy — falls back to the committed constant', () => {
      restoreFns.push(
        mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: undefined }),
      );
      const ref = resolveActiveItemNftReference('amoy', AMOY_COMMITTED, TOKYO_ID);
      expect(ref).not.toBeNull();
      expect(ref!.contractAddress).toBe(AMOY_COMMITTED);
    });
  });
});
