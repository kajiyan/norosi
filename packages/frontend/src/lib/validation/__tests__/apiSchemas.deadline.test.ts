/**
 * Tests for the `deadline` field in signatureResponseSchema (Issue #57).
 *
 * Covers F2 from the Issue #57 PR plan: the zod schema MUST require a
 * `deadline` field, so any future regression where the /api/signature
 * route forgets to emit it is caught client-side at parse time.
 */

import { signatureResponseSchema, parseSignatureResponse } from '../apiSchemas';

const baseValidResponse = {
  signature: '0xabcdef',
  h3Values: {
    h3r6: '862a100c9b00000',
    h3r8: '882a100c9b08000',
    h3r10: '8a2a100c9b01000',
    h3r12: '8c2a100c9b01200',
  },
  computedColorIndex: 5,
  colorIndexSource: 'api',
  computedElevation: 100.0,
  elevationSource: 'gsi',
  scaledLatitude: '35658400',
  scaledLongitude: '139745400',
  scaledElevation: '1000000',
  nonce: '0',
  deadline: '1771872000',
  timestamp: '2026-05-26T10:00:00.000Z',
  requestId: 'test-request-id',
} as const;

describe('signatureResponseSchema deadline (Issue #57, F2)', () => {
  it('accepts a response that includes a valid deadline string', () => {
    const result = signatureResponseSchema.safeParse(baseValidResponse);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.deadline).toBe('1771872000');
    }
  });

  it('rejects a response that omits the deadline field', () => {
    const { deadline: _omitted, ...withoutDeadline } = baseValidResponse;
    void _omitted;
    const result = signatureResponseSchema.safeParse(withoutDeadline);
    expect(result.success).toBe(false);
    if (!result.success) {
      const issuePaths = result.error.issues.map((i) => i.path.join('.'));
      expect(issuePaths).toContain('deadline');
    }
  });

  it('rejects a response with a non-numeric deadline', () => {
    const result = signatureResponseSchema.safeParse({ ...baseValidResponse, deadline: 'foo' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issuePaths = result.error.issues.map((i) => i.path.join('.'));
      expect(issuePaths).toContain('deadline');
    }
  });

  it('parseSignatureResponse surfaces the deadline parse error structurally', () => {
    const { deadline: _omitted, ...withoutDeadline } = baseValidResponse;
    void _omitted;
    const parseResult = parseSignatureResponse(withoutDeadline);
    expect(parseResult.success).toBe(false);
  });
});
