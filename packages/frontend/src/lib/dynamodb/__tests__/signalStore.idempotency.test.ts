/** @jest-environment node */
/**
 * PR1B-SIGNAL — DynamoDB idempotency contract.
 *
 * The AWS SDK is mocked by hand, matching the existing DynamoDB store tests. These
 * tests pin the safety properties that cannot be inferred from the returned Signal:
 * the two-item transaction, strong replay reads, TTL-lag handling, and fail-closed
 * conflict/gone/error behavior.
 */
import type { Signal } from '@/types';

const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: class {} }));
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: () => ({ send: mockSend }) },
  PutCommand: class {
    __type = 'Put';
    constructor(public input: Record<string, unknown>) {}
  },
  QueryCommand: class {
    __type = 'Query';
    constructor(public input: Record<string, unknown>) {}
  },
  GetCommand: class {
    __type = 'Get';
    constructor(public input: Record<string, unknown>) {}
  },
  TransactWriteCommand: class {
    __type = 'TransactWrite';
    constructor(public input: Record<string, unknown>) {}
  },
}));

const oldSignalsTableName = process.env.SIGNALS_TABLE_NAME;
const oldIdempotencyTableName = process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME;
process.env.SIGNALS_TABLE_NAME = 'test-signals';
process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME = 'test-signal-idempotency';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const store = require('../signalStore') as typeof import('../signalStore');

const NOW_SECONDS = 1_000_000;
const NOW_MS = NOW_SECONDS * 1000;
const KEY_DIGEST = 'a'.repeat(64);
const PAYLOAD_HASH = 'b'.repeat(64);
const OTHER_PAYLOAD_HASH = 'c'.repeat(64);

const baseParams: Parameters<typeof store.createSignalIdempotently>[0] = {
  latitude: 35_678_900,
  longitude: 139_765_400,
  quadrant: 0,
  h3r6: 'h3-r6',
  h3r8: 'h3-r8',
  h3r10: 'h3-r10',
  h3r12: 'h3-r12',
  message: 'private signal message',
  rootId: '',
  rootType: 'signal',
};

function committedSignal(overrides: Partial<Signal> = {}): Signal {
  return {
    signalId: 'sig_committed',
    latitude: 35_678_900,
    longitude: 139_765_400,
    quadrant: 0,
    h3r6: 'h3-r6',
    h3r8: 'h3-r8',
    h3r10: 'h3-r10',
    h3r12: 'h3-r12',
    message: 'private signal message',
    colorIndex: 13,
    rootId: 'sig_committed',
    rootType: 'signal',
    createdAt: NOW_SECONDS,
    expiresAt: NOW_SECONDS + 3600,
    ...overrides,
  };
}

function marker(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    keyDigest: KEY_DIGEST,
    payloadHash: PAYLOAD_HASH,
    signalH3r8: 'h3-r8',
    signalId: 'sig_committed',
    expiresAt: NOW_SECONDS + 3600,
    ...overrides,
  };
}

describe('signalStore idempotency', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
    mockSend.mockReset();
    process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME = 'test-signal-idempotency';
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (oldSignalsTableName === undefined) delete process.env.SIGNALS_TABLE_NAME;
    else process.env.SIGNALS_TABLE_NAME = oldSignalsTableName;

    if (oldIdempotencyTableName === undefined) {
      delete process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME;
    } else {
      process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME = oldIdempotencyTableName;
    }
  });

  it('atomically writes one Signal and one minimal marker with the same expiry', async () => {
    mockSend.mockResolvedValueOnce({});

    const result = await store.createSignalIdempotently(baseParams, {
      keyDigest: KEY_DIGEST,
      payloadHash: PAYLOAD_HASH,
    });

    expect(result.replayed).toBe(false);
    expect(mockSend).toHaveBeenCalledTimes(1);

    const command = mockSend.mock.calls[0][0];
    expect(command.__type).toBe('TransactWrite');
    const transactItems = command.input.TransactItems as Array<{
      Put: Record<string, unknown>;
    }>;
    expect(transactItems).toHaveLength(2);

    const signalPut = transactItems[0].Put;
    const markerPut = transactItems[1].Put;
    const signalItem = signalPut.Item as Signal & { expiredRootShard?: string };
    const markerItem = markerPut.Item as Record<string, unknown>;

    expect(signalPut.TableName).toBe('test-signals');
    expect(signalPut.ConditionExpression).toBe(
      'attribute_not_exists(h3r8) AND attribute_not_exists(signalId)',
    );
    expect(signalItem.signalId).toMatch(/^sig_1000000_[0-9a-f]{12}$/);
    expect(signalItem.rootId).toBe(signalItem.signalId);
    expect(signalItem.expiredRootShard).toBe('signal');

    expect(markerPut.TableName).toBe('test-signal-idempotency');
    expect(markerPut.ConditionExpression).toBe(
      'attribute_not_exists(keyDigest) OR #expiresAt <= :now',
    );
    expect(markerPut.ExpressionAttributeValues).toEqual({ ':now': NOW_SECONDS });
    expect(markerItem).toEqual({
      schemaVersion: 1,
      keyDigest: KEY_DIGEST,
      payloadHash: PAYLOAD_HASH,
      signalH3r8: signalItem.h3r8,
      signalId: signalItem.signalId,
      expiresAt: signalItem.expiresAt,
    });
    expect(markerItem).not.toHaveProperty('message');
    expect(markerItem).not.toHaveProperty('latitude');
    expect(markerItem).not.toHaveProperty('longitude');
    expect(JSON.stringify(markerItem)).not.toContain('private signal message');
    expect(result.signal).toEqual(
      expect.objectContaining({
        signalId: signalItem.signalId,
        expiresAt: signalItem.expiresAt,
      }),
    );
  });

  it('replays through strong reads of both the marker and source-of-truth Signal', async () => {
    const signal = committedSignal();
    mockSend.mockResolvedValueOnce({ Item: marker() }).mockResolvedValueOnce({ Item: signal });

    await expect(store.findIdempotentSignal(KEY_DIGEST, PAYLOAD_HASH)).resolves.toEqual(signal);

    expect(mockSend).toHaveBeenCalledTimes(2);
    const markerGet = mockSend.mock.calls[0][0];
    const signalGet = mockSend.mock.calls[1][0];
    expect(markerGet.__type).toBe('Get');
    expect(markerGet.input).toEqual({
      TableName: 'test-signal-idempotency',
      Key: { keyDigest: KEY_DIGEST },
      ConsistentRead: true,
    });
    expect(signalGet.__type).toBe('Get');
    expect(signalGet.input).toEqual(
      expect.objectContaining({
        TableName: 'test-signals',
        Key: { h3r8: 'h3-r8', signalId: 'sig_committed' },
        ConsistentRead: true,
      }),
    );
  });

  it('rejects a live marker reused with a different payload before reading the Signal', async () => {
    mockSend.mockResolvedValueOnce({ Item: marker() });

    await expect(store.findIdempotentSignal(KEY_DIGEST, OTHER_PAYLOAD_HASH)).rejects.toBeInstanceOf(
      store.SignalIdempotencyConflictError,
    );
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('treats a physically present but logically expired marker as a miss', async () => {
    mockSend.mockResolvedValueOnce({
      Item: marker({ payloadHash: OTHER_PAYLOAD_HASH, expiresAt: NOW_SECONDS }),
    });

    await expect(store.findIdempotentSignal(KEY_DIGEST, PAYLOAD_HASH)).resolves.toBeNull();
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('fails closed with ResultGone when a live marker points to a missing Signal', async () => {
    mockSend.mockResolvedValueOnce({ Item: marker() }).mockResolvedValueOnce({});

    await expect(store.findIdempotentSignal(KEY_DIGEST, PAYLOAD_HASH)).rejects.toBeInstanceOf(
      store.SignalIdempotencyResultGoneError,
    );
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('recovers an ambiguous transaction failure by replaying the committed result', async () => {
    const transactionError = new Error('transaction response lost');
    const signal = committedSignal();
    mockSend
      .mockRejectedValueOnce(transactionError)
      .mockResolvedValueOnce({ Item: marker() })
      .mockResolvedValueOnce({ Item: signal });

    await expect(
      store.createSignalIdempotently(baseParams, {
        keyDigest: KEY_DIGEST,
        payloadHash: PAYLOAD_HASH,
      }),
    ).resolves.toEqual({ signal, replayed: true });

    expect(mockSend.mock.calls.map(([command]) => command.__type)).toEqual([
      'TransactWrite',
      'Get',
      'Get',
    ]);
  });

  it('preserves the transaction error when recovery finds no committed marker', async () => {
    const transactionError = new Error('dynamodb unavailable');
    mockSend.mockRejectedValueOnce(transactionError).mockResolvedValueOnce({});

    await expect(
      store.createSignalIdempotently(baseParams, {
        keyDigest: KEY_DIGEST,
        payloadHash: PAYLOAD_HASH,
      }),
    ).rejects.toBe(transactionError);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('requires the idempotency table at call time without issuing a DynamoDB request', async () => {
    delete process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME;

    await expect(store.findIdempotentSignal(KEY_DIGEST, PAYLOAD_HASH)).rejects.toThrow(
      'SIGNAL_IDEMPOTENCY_TABLE_NAME',
    );
    expect(mockSend).not.toHaveBeenCalled();
  });
});
