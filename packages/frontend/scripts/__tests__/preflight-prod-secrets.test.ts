/** @jest-environment node */
import { privateKeyToAccount } from 'viem/accounts';
import { runPreflight } from '../preflight-prod-secrets';
import type { SignerResolution } from '../../src/lib/config/envFieldSchemas';

const DUMMY_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const DERIVED = privateKeyToAccount(DUMMY_KEY).address;
const OTHER = '0x1111111111111111111111111111111111111111';

const GOOD_ENV: Record<string, string | undefined> = {
  POLYGON_SUBGRAPH_URL:
    'https://api.studio.thegraph.com/query/112389/geo-relational-nft-polygon/v1.0',
  JWT_SECRET: 'a-strong-jwt-secret-value-of-sufficient-length-123',
  SIGNER_PRIVATE_KEY: DUMMY_KEY,
  UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'AX-some-upstash-token-value',
};

const resolverReturning = (res: SignerResolution) => ({
  resolveExpectedSigner: async () => res,
});

const REQUIRED_VARS = [
  'POLYGON_SUBGRAPH_URL',
  'JWT_SECRET',
  'SIGNER_PRIVATE_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
];

describe('runPreflight (Issue #177)', () => {
  it('bad env → exit 1, names every invalid var, never calls the resolver, leaks no values', async () => {
    const resolver = jest.fn();
    const res = await runPreflight(
      {
        POLYGON_SUBGRAPH_URL: '',
        JWT_SECRET: '   ',
        SIGNER_PRIVATE_KEY: '0x' + 'z'.repeat(64),
        UPSTASH_REDIS_REST_URL: '',
        UPSTASH_REDIS_REST_TOKEN: '',
      },
      { resolveExpectedSigner: resolver },
    );
    expect(res.code).toBe(1);
    const joined = res.messages.join('\n');
    for (const name of REQUIRED_VARS) expect(joined).toContain(name);
    // signer had invalid format → derivation/resolver path skipped (manifest/RPC-independent)
    expect(resolver).not.toHaveBeenCalled();
    // the invalid key value itself must never be echoed
    expect(joined).not.toContain('zzzz');
  });

  it('out-of-range private key → exit 1 with a FIXED message that leaks no key representation', async () => {
    // 64 f's passes the hex regex but exceeds the secp256k1 order → derivation throws.
    // viem's exception embeds the key's DECIMAL value; it must never reach the output.
    const OUT_OF_RANGE = '0x' + 'f'.repeat(64);
    // Derive the decimal from the key itself so the assertion can't drift from the input.
    const KEY_AS_DECIMAL = BigInt(OUT_OF_RANGE).toString();
    const resolver = jest.fn();
    const res = await runPreflight(
      { ...GOOD_ENV, SIGNER_PRIVATE_KEY: OUT_OF_RANGE },
      { resolveExpectedSigner: resolver },
    );
    expect(res.code).toBe(1);
    const joined = res.messages.join('\n');
    expect(joined).toContain('SIGNER_PRIVATE_KEY: could not derive an address');
    expect(joined).not.toContain(KEY_AS_DECIMAL); // decimal form (GitHub masking can't catch it)
    expect(joined).not.toContain('f'.repeat(64)); // hex form
    expect(resolver).not.toHaveBeenCalled();
  });

  it('good env + on-chain match → exit 0, no errors', async () => {
    const res = await runPreflight(
      GOOD_ENV,
      resolverReturning({ onChain: DERIVED, manifest: null }),
    );
    expect(res.code).toBe(0);
    expect(res.errors).toEqual([]);
  });

  it('on-chain mismatch → exit 1, masked addresses, no secret values leaked', async () => {
    const res = await runPreflight(GOOD_ENV, resolverReturning({ onChain: OTHER, manifest: null }));
    expect(res.code).toBe(1);
    const joined = res.messages.join('\n');
    expect(joined).toMatch(/SIGNER_PRIVATE_KEY: derived signer .+ != on-chain authorizedSigner/);
    // addresses are masked (full strings absent)
    expect(joined).not.toContain(DERIVED);
    expect(joined).not.toContain(OTHER);
    // secrets never appear
    expect(joined).not.toContain(GOOD_ENV.JWT_SECRET as string);
    expect(joined).not.toContain(GOOD_ENV.UPSTASH_REDIS_REST_TOKEN as string);
    expect(joined).not.toContain(DUMMY_KEY);
  });

  it('on-chain match but stale manifest → exit 0 with manifest-stale warning', async () => {
    const res = await runPreflight(
      GOOD_ENV,
      resolverReturning({ onChain: DERIVED, manifest: OTHER }),
    );
    expect(res.code).toBe(0);
    expect(res.warnings.join('\n')).toMatch(/manifest-stale/);
  });

  it('on-chain unreadable + manifest disagrees → exit 0 with strong warning (does not block)', async () => {
    const res = await runPreflight(
      GOOD_ENV,
      resolverReturning({ onChain: null, manifest: OTHER, rpcError: 'rpc off' }),
    );
    expect(res.code).toBe(0);
    expect(res.warnings.join('\n')).toMatch(/on-chain could not be read/);
  });

  it('authorizedSigner() missing (functionMissing) → exit 1 even when the manifest matches (#155)', async () => {
    // Post-#155 the runtime 503s every mint against such a contract and the
    // deploy smoke treats 503s as transient — the preflight must block, and a
    // matching manifest must NOT soften it to a fallback warning.
    const res = await runPreflight(
      GOOD_ENV,
      resolverReturning({
        onChain: null,
        manifest: DERIVED,
        rpcError: 'authorizedSigner() missing on contract (ContractFunctionZeroDataError)',
        functionMissing: true,
      }),
    );
    expect(res.code).toBe(1);
    expect(res.errors.join('\n')).toMatch(/no authorizedSigner\(\)/);
    expect(res.errors.join('\n')).toMatch(/503 every mint/);
  });

  it('neither on-chain nor manifest → exit 0 with skip warning', async () => {
    const res = await runPreflight(GOOD_ENV, resolverReturning({ onChain: null, manifest: null }));
    expect(res.code).toBe(0);
    expect(res.warnings.join('\n')).toMatch(/skipped/);
  });
});
