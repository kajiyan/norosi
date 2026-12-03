import {
  emitWarmKeyMismatch403,
  emitLookupUnavailable503,
  emitSignerVerifyOk,
  emitSignatureReject,
  type SignatureRejectReason,
} from '../signatureMetrics';

/** Parse the single EMF line the emitter wrote to stdout. */
function lastPayload(logSpy: jest.SpyInstance): Record<string, unknown> {
  expect(logSpy).toHaveBeenCalledTimes(1);
  return JSON.parse(logSpy.mock.calls[0][0] as string);
}

/** The EMF metric-directive object (`_aws.CloudWatchMetrics[0]`). */
function metricDirective(payload: Record<string, unknown>): {
  Namespace: string;
  Dimensions: string[][];
  Metrics: Array<{ Name: string; Unit: string }>;
} {
  const aws = payload._aws as { CloudWatchMetrics: unknown[] };
  return aws.CloudWatchMetrics[0] as ReturnType<typeof metricDirective>;
}

describe('signatureMetrics', () => {
  const originalStage = process.env.STAGE;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    process.env.STAGE = 'production';
  });

  afterEach(() => {
    logSpy.mockRestore();
    if (originalStage === undefined) {
      delete process.env.STAGE;
    } else {
      process.env.STAGE = originalStage;
    }
  });

  // ---- single-dimension [['Stage']] metrics --------------------------------
  describe.each([
    ['WarmKeyMismatch403', emitWarmKeyMismatch403, 'error'],
    ['LookupUnavailable503', emitLookupUnavailable503, 'warn'],
    ['SignerVerifyOk', emitSignerVerifyOk, 'info'],
  ] as const)('%s', (metricName, emit, level) => {
    it('emits one EMF line in NOROSI/Signature with Dimensions [["Stage"]]', () => {
      emit({ requestId: 'req-123' });
      const payload = lastPayload(logSpy);
      const directive = metricDirective(payload);

      expect(directive.Namespace).toBe('NOROSI/Signature');
      expect(directive.Dimensions).toEqual([['Stage']]);
      expect(directive.Metrics).toEqual([{ Name: metricName, Unit: 'Count' }]);
      expect(payload.Stage).toBe('production');
      expect(payload[metricName]).toBe(1);
      expect(payload.level).toBe(level);
    });

    it('carries requestId as a PLAIN FIELD, never a Dimension', () => {
      emit({ requestId: 'req-abc' });
      const payload = lastPayload(logSpy);
      expect(payload.requestId).toBe('req-abc');
      // The unbounded id must never appear in any Dimensions tuple (cardinality).
      const dims = metricDirective(payload).Dimensions.flat();
      expect(dims).not.toContain('requestId');
      expect(dims).toEqual(['Stage']);
    });
  });

  it('falls back to Stage="unknown" when STAGE is unset', () => {
    delete process.env.STAGE;
    emitWarmKeyMismatch403({ requestId: 'r' });
    expect(lastPayload(logSpy).Stage).toBe('unknown');
  });

  // ---- SignatureReject [['Stage','Reason']] --------------------------------
  describe('emitSignatureReject', () => {
    it.each(['auth', 'validation', 'address-mismatch'] as const)(
      'emits SignatureReject with Dimensions [["Stage","Reason"]] for reason=%s',
      (reason) => {
        emitSignatureReject(reason, { requestId: 'rid' });
        const payload = lastPayload(logSpy);
        const directive = metricDirective(payload);

        expect(directive.Namespace).toBe('NOROSI/Signature');
        expect(directive.Dimensions).toEqual([['Stage', 'Reason']]);
        expect(directive.Metrics).toEqual([{ Name: 'SignatureReject', Unit: 'Count' }]);
        expect(payload.Stage).toBe('production');
        expect(payload.Reason).toBe(reason);
        expect(payload.SignatureReject).toBe(1);
        expect(payload.requestId).toBe('rid');
      },
    );

    it('clamps an unknown reason to "validation" (never fails open to a label)', () => {
      emitSignatureReject('totally-bogus' as unknown as SignatureRejectReason, {
        requestId: 'rid',
      });
      expect(lastPayload(logSpy).Reason).toBe('validation');
    });

    it('keeps requestId out of the Dimensions tuple', () => {
      emitSignatureReject('auth', { requestId: 'rid' });
      const dims = metricDirective(lastPayload(logSpy)).Dimensions.flat();
      expect(dims).toEqual(['Stage', 'Reason']);
      expect(dims).not.toContain('requestId');
    });
  });
});
