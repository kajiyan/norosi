/**
 * Tests for signatureRequestChainSchema ref-array cardinality (Issue #226).
 *
 * The contract's _extractSingleSelfParent (#59 policy E) accepts EXACTLY one
 * reference, so the schema pins `.length(1)` on both ref arrays. The
 * env-dependent self-address constraint is enforced in /api/signature, not
 * here — these tests only guard the cardinality tightening.
 */

import { maxUint256 } from 'viem';
import { signatureRequestChainSchema } from '../apiSchemas';

const CONTRACT_ADDRESS = '0x' + 'b'.repeat(40);

const baseValidChainRequest = {
  address: '0x' + 'a'.repeat(40),
  latitude: 35.6789,
  longitude: 139.7654,
  text: 'hello world',
  refAddresses: [CONTRACT_ADDRESS],
  refTokenIds: ['1'],
} as const;

describe('signatureRequestChainSchema ref cardinality (Issue #226)', () => {
  it('accepts exactly one reference', () => {
    const result = signatureRequestChainSchema.safeParse(baseValidChainRequest);
    expect(result.success).toBe(true);
  });

  it('rejects empty ref arrays', () => {
    const result = signatureRequestChainSchema.safeParse({
      ...baseValidChainRequest,
      refAddresses: [],
      refTokenIds: [],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issuePaths = result.error.issues.map((i) => i.path.join('.'));
      expect(issuePaths).toEqual(expect.arrayContaining(['refAddresses', 'refTokenIds']));
    }
  });

  it('rejects two references', () => {
    const result = signatureRequestChainSchema.safeParse({
      ...baseValidChainRequest,
      refAddresses: [CONTRACT_ADDRESS, CONTRACT_ADDRESS],
      refTokenIds: ['1', '2'],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issuePaths = result.error.issues.map((i) => i.path.join('.'));
      expect(issuePaths).toEqual(expect.arrayContaining(['refAddresses', 'refTokenIds']));
    }
  });
});

describe('refTokenIds format (Issue #303)', () => {
  function parseWithRefTokenId(id: unknown) {
    return signatureRequestChainSchema.safeParse({
      ...baseValidChainRequest,
      refTokenIds: [id],
    });
  }

  it.each([
    ['non-numeric', 'abc'],
    ['decimal fraction', '1.5'],
    ['negative', '-1'],
    ['leading zero', '01'],
    ['empty string', ''],
    ['79 digits (over length gate)', '1' + '0'.repeat(78)],
    ['78 digits but > maxUint256', (maxUint256 + BigInt(1)).toString()],
    ['JSON number', 1],
  ])('rejects %s refTokenId', (_label, id) => {
    const result = parseWithRefTokenId(id);
    expect(result.success).toBe(false);
    if (!result.success) {
      const issuePaths = result.error.issues.map((i) => i.path.join('.'));
      expect(issuePaths).toContain('refTokenIds.0');
    }
  });

  it.each([
    ["'0' (encodeTokenId(0,0) = 0)", '0'],
    ["'1'", '1'],
    ['maxUint256 exactly (78 digits)', maxUint256.toString()],
  ])('accepts %s', (_label, id) => {
    const result = parseWithRefTokenId(id);
    expect(result.success).toBe(true);
    if (result.success) {
      // No transform: the parsed value stays a string (z.infer stability).
      expect(result.data.refTokenIds).toEqual([id]);
      expect(typeof result.data.refTokenIds[0]).toBe('string');
    }
  });
});
