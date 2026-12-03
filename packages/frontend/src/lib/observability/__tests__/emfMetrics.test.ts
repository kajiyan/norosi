import { emitElevationProxyFailure, emitSharedStoreFailure } from '../emfMetrics';

describe('emitSharedStoreFailure', () => {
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

  it('emits a well-formed EMF payload with Stage and Operation dimensions', () => {
    process.env.STAGE = 'production';
    emitSharedStoreFailure('rate-limit-check', new Error('ENOTFOUND example.upstash.io'));

    expect(logSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);

    expect(payload._aws.CloudWatchMetrics[0].Namespace).toBe('NOROSI/SharedStore');
    expect(payload._aws.CloudWatchMetrics[0].Dimensions).toEqual([['Stage', 'Operation']]);
    expect(payload._aws.CloudWatchMetrics[0].Metrics).toEqual([
      { Name: 'SharedStoreFailure', Unit: 'Count' },
    ]);
    expect(typeof payload._aws.Timestamp).toBe('number');

    expect(payload.Stage).toBe('production');
    expect(payload.Operation).toBe('rate-limit-check');
    expect(payload.SharedStoreFailure).toBe(1);
    expect(payload.failureClass).toBe('store-operation-failed');
    expect(payload).not.toHaveProperty('errorName');
    expect(payload).not.toHaveProperty('errorMessage');
    expect(logSpy.mock.calls[0][0]).not.toContain('example.upstash.io');
    expect(payload.level).toBe('error');
  });

  it('falls back to Stage="unknown" when STAGE env var is not set', () => {
    delete process.env.STAGE;
    emitSharedStoreFailure('nonce-consume', new Error('boom'));

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.Stage).toBe('unknown');
    expect(payload.Operation).toBe('nonce-consume');
  });

  it('clamps an unsupported stage instead of creating an unbounded dimension', () => {
    process.env.STAGE = 'preview-from-user-input';
    emitSharedStoreFailure('rate-limit-check', new Error('boom'));

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.Stage).toBe('unknown');
  });

  it('does not serialize non-Error throwables', () => {
    process.env.STAGE = 'dev';
    emitSharedStoreFailure('nonce-consume', 'string thrown');

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.failureClass).toBe('store-operation-failed');
    expect(logSpy.mock.calls[0][0]).not.toContain('string thrown');
  });
});

describe('emitElevationProxyFailure', () => {
  // Self-contained scaffolding (duplicated, not hoisted, so the
  // emitSharedStoreFailure block above stays byte-identical). This test pins the
  // EMF payload shape that the prod `ElevationProxyFailure-default` alarm's
  // `dimensions: { Stage, Mode }` must match exactly — a drift here would make the
  // alarm sit in INSUFFICIENT_DATA and silently never fire.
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

  it('emits a well-formed EMF payload with Stage and Mode dimensions', () => {
    process.env.STAGE = 'production';
    emitElevationProxyFailure('default', new Error('both sources down'));

    expect(logSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);

    expect(payload._aws.CloudWatchMetrics[0].Namespace).toBe('NOROSI/Elevation');
    expect(payload._aws.CloudWatchMetrics[0].Dimensions).toEqual([['Stage', 'Mode']]);
    expect(payload._aws.CloudWatchMetrics[0].Metrics).toEqual([
      { Name: 'ElevationProxyFailure', Unit: 'Count' },
    ]);
    expect(typeof payload._aws.Timestamp).toBe('number');

    expect(payload.Stage).toBe('production');
    expect(payload.Mode).toBe('default');
    expect(payload.ElevationProxyFailure).toBe(1);
    expect(payload.errorName).toBe('Error');
    expect(payload.errorMessage).toBe('both sources down');
    expect(payload.level).toBe('error');
  });

  it('falls back to Stage="unknown" when STAGE env var is not set', () => {
    delete process.env.STAGE;
    emitElevationProxyFailure('default', new Error('boom'));

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.Stage).toBe('unknown');
    expect(payload.Mode).toBe('default');
  });

  it('handles non-Error throwables', () => {
    process.env.STAGE = 'dev';
    emitElevationProxyFailure('default', 'string thrown');

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.errorName).toBe('Unknown');
    expect(payload.errorMessage).toBe('string thrown');
  });
});
