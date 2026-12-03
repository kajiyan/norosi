import {
  contractAddressSchema,
  evaluateSigner,
  jwtSecretSchema,
  polygonSubgraphUrlSchema,
  signerPrivateKeySchema,
  upstashTokenSchema,
  upstashUrlSchema,
} from '../envFieldSchemas';

describe('envFieldSchemas (Issue #177 shared validation rules)', () => {
  describe('jwtSecretSchema', () => {
    it('accepts a 32+ char secret', () => {
      expect(jwtSecretSchema.safeParse('x'.repeat(32)).success).toBe(true);
    });
    it('rejects a 31 char secret', () => {
      expect(jwtSecretSchema.safeParse('x'.repeat(31)).success).toBe(false);
    });
    it('rejects a whitespace-only 32 char secret', () => {
      expect(jwtSecretSchema.safeParse(' '.repeat(32)).success).toBe(false);
    });
    it('rejects the doc placeholder', () => {
      expect(jwtSecretSchema.safeParse('your-secret-key-here').success).toBe(false);
    });
    it('rejects an empty string', () => {
      expect(jwtSecretSchema.safeParse('').success).toBe(false);
    });
  });

  describe('signerPrivateKeySchema', () => {
    it('accepts 0x + 64 hex chars', () => {
      expect(signerPrivateKeySchema.safeParse('0x' + 'a'.repeat(64)).success).toBe(true);
    });
    it('rejects 0x + 64 NON-hex chars', () => {
      expect(signerPrivateKeySchema.safeParse('0x' + 'z'.repeat(64)).success).toBe(false);
    });
    it('rejects a key without the 0x prefix', () => {
      expect(signerPrivateKeySchema.safeParse('a'.repeat(66)).success).toBe(false);
    });
    it('rejects wrong lengths (65 / 67)', () => {
      expect(signerPrivateKeySchema.safeParse('0x' + 'a'.repeat(63)).success).toBe(false);
      expect(signerPrivateKeySchema.safeParse('0x' + 'a'.repeat(65)).success).toBe(false);
    });
    it('rejects an empty string', () => {
      expect(signerPrivateKeySchema.safeParse('').success).toBe(false);
    });
  });

  describe('contractAddressSchema', () => {
    it('accepts 0x + 40 hex chars', () => {
      expect(contractAddressSchema.safeParse('0x' + 'a'.repeat(40)).success).toBe(true);
    });
    it('rejects 0x + 40 NON-hex chars', () => {
      expect(contractAddressSchema.safeParse('0x' + 'z'.repeat(40)).success).toBe(false);
    });
    it('rejects wrong lengths (39 / 41)', () => {
      expect(contractAddressSchema.safeParse('0x' + 'a'.repeat(39)).success).toBe(false);
      expect(contractAddressSchema.safeParse('0x' + 'a'.repeat(41)).success).toBe(false);
    });
  });

  describe('polygonSubgraphUrlSchema', () => {
    it('accepts a valid polygon https URL', () => {
      expect(
        polygonSubgraphUrlSchema.safeParse(
          'https://api.studio.thegraph.com/query/112389/geo-relational-nft-polygon/v1.0',
        ).success,
      ).toBe(true);
    });
    it('rejects empty / whitespace', () => {
      expect(polygonSubgraphUrlSchema.safeParse('').success).toBe(false);
      expect(polygonSubgraphUrlSchema.safeParse('   ').success).toBe(false);
    });
    it('rejects non-https', () => {
      expect(polygonSubgraphUrlSchema.safeParse('http://example.com/x').success).toBe(false);
    });
    it('rejects a non-URL string', () => {
      expect(polygonSubgraphUrlSchema.safeParse('not-a-url').success).toBe(false);
    });
    it('rejects testnet endpoints (amoy / sepolia / mumbai / testnet)', () => {
      expect(
        polygonSubgraphUrlSchema.safeParse(
          'https://api.studio.thegraph.com/query/112389/geo-relational-nft-amoy/v4.0',
        ).success,
      ).toBe(false);
      expect(polygonSubgraphUrlSchema.safeParse('https://x.example/sepolia/v1').success).toBe(
        false,
      );
      expect(polygonSubgraphUrlSchema.safeParse('https://x.example/mumbai/v1').success).toBe(false);
      expect(polygonSubgraphUrlSchema.safeParse('https://x.example/testnet/v1').success).toBe(
        false,
      );
    });
    it('rejects the dev Studio slug (norosi-dev) but allows the prod slug (norosi)', () => {
      // The documented Amoy/dev endpoint contains no testnet token — only the slug.
      expect(
        polygonSubgraphUrlSchema.safeParse(
          'https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.2',
        ).success,
      ).toBe(false);
      // A Studio URL of the production slug (`norosi`) must still pass the schema — it is the
      // ROLLBACK.md §4.2 escape hatch. (Whether Studio still serves it is a separate question:
      // on 2026-11-10 it did not; §4.2 says how to check.)
      expect(
        polygonSubgraphUrlSchema.safeParse(
          'https://api.studio.thegraph.com/query/1754823/norosi/v1.1.0',
        ).success,
      ).toBe(true);
    });
  });

  describe('upstashUrlSchema / upstashTokenSchema', () => {
    it('accepts a valid https url and a non-empty token', () => {
      expect(upstashUrlSchema.safeParse('https://example.upstash.io').success).toBe(true);
      expect(upstashTokenSchema.safeParse('AX-some-token').success).toBe(true);
    });
    it('rejects empty / whitespace', () => {
      expect(upstashUrlSchema.safeParse('').success).toBe(false);
      expect(upstashUrlSchema.safeParse('   ').success).toBe(false);
      expect(upstashTokenSchema.safeParse('').success).toBe(false);
      expect(upstashTokenSchema.safeParse('   ').success).toBe(false);
    });
    it('rejects non-https upstash url', () => {
      expect(upstashUrlSchema.safeParse('http://example.upstash.io').success).toBe(false);
    });
  });

  describe('evaluateSigner (pure, network-free; hard fail only on on-chain mismatch)', () => {
    const A = '0x3333333333333333333333333333333333333333';
    const B = '0x1111111111111111111111111111111111111111';

    it('match when on-chain equals derived (case-insensitive)', () => {
      const v = evaluateSigner(A.toLowerCase(), { onChain: A, manifest: null });
      expect(v.verdict).toBe('match');
    });

    it('match + manifest-stale WARNING when on-chain agrees but manifest differs (exit 0)', () => {
      const v = evaluateSigner(A, { onChain: A, manifest: B });
      expect(v.verdict).toBe('match');
      if (v.verdict === 'match') {
        expect(v.warnings.join(' ')).toMatch(/manifest-stale/);
      }
    });

    it('mismatch (HARD FAIL) when on-chain readable and derived differs', () => {
      const v = evaluateSigner(B, { onChain: A, manifest: null });
      expect(v.verdict).toBe('mismatch');
      if (v.verdict === 'mismatch') {
        expect(v.expected).toBe(A);
        expect(v.derived).toBe(B);
      }
    });

    it('match-fallback (warning) when on-chain unreadable but manifest equals derived', () => {
      const v = evaluateSigner(A, { onChain: null, manifest: A, rpcError: 'rpc off' });
      expect(v.verdict).toBe('match-fallback');
    });

    it('mismatch-fallback (warning, exit 0) when on-chain unreadable and manifest differs', () => {
      const v = evaluateSigner(B, { onChain: null, manifest: A, rpcError: 'rpc off' });
      expect(v.verdict).toBe('mismatch-fallback');
    });

    it('skipped when neither on-chain nor manifest is available', () => {
      const v = evaluateSigner(A, { onChain: null, manifest: null });
      expect(v.verdict).toBe('skipped');
    });

    it('missing-function (HARD FAIL) beats a matching manifest — no fallback softening (#155)', () => {
      const v = evaluateSigner(A, {
        onChain: null,
        manifest: A,
        rpcError: 'authorizedSigner() missing on contract (ContractFunctionZeroDataError)',
        functionMissing: true,
      });
      expect(v.verdict).toBe('missing-function');
      if (v.verdict === 'missing-function') {
        expect(v.reason).toMatch(/authorizedSigner\(\) missing/);
      }
    });
  });
});
