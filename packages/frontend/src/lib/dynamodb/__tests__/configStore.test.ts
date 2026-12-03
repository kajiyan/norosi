/** @jest-environment node */
/**
 * Issue #323 Phase 2 — configStore (venue NFT-map cutoff read/write).
 *
 * Mocks the AWS SDK by hand (mirrors signalStore.test.ts). A single `mockSend` stands in
 * for the module-scope DocumentClient so Get/Update responses are scripted per test.
 */
jest.mock('server-only', () => ({}));
jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: class {} }));

const mockSend = jest.fn();
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: () => ({ send: mockSend }) },
  GetCommand: class {
    __type = 'Get';
    constructor(public input: Record<string, unknown>) {}
  },
  UpdateCommand: class {
    __type = 'Update';
    constructor(public input: Record<string, unknown>) {}
  },
}));

const { getNftMapCutoff, setNftMapCutoff, CutoffRevisionConflictError } =
  require('../configStore') as typeof import('../configStore');

describe('configStore (Issue #323 Phase 2)', () => {
  const OLD_TABLE = process.env.CONFIG_TABLE_NAME;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CONFIG_TABLE_NAME = 'test-config';
  });
  afterAll(() => {
    if (OLD_TABLE === undefined) delete process.env.CONFIG_TABLE_NAME;
    else process.env.CONFIG_TABLE_NAME = OLD_TABLE;
  });

  describe('getNftMapCutoff', () => {
    it('absent item → {0,0,0} with a ConsistentRead Get on the fixed key', async () => {
      mockSend.mockResolvedValueOnce({});
      const result = await getNftMapCutoff();
      expect(result).toEqual({ cutoffEpochSec: 0, revision: 0, updatedAt: 0 });
      const cmd = mockSend.mock.calls[0][0];
      expect(cmd.__type).toBe('Get');
      expect(cmd.input.ConsistentRead).toBe(true);
      expect(cmd.input.Key).toEqual({ key: 'nft-map-cutoff' });
    });

    it('valid item → parsed values', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { key: 'nft-map-cutoff', cutoffEpochSec: 100, revision: 3, updatedAt: 99 },
      });
      expect(await getNftMapCutoff()).toEqual({ cutoffEpochSec: 100, revision: 3, updatedAt: 99 });
    });

    it('malformed item (negative field) → throw (never swallowed to 0)', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { key: 'nft-map-cutoff', cutoffEpochSec: -1, revision: 3, updatedAt: 99 },
      });
      await expect(getNftMapCutoff()).rejects.toThrow();
    });

    it('CONFIG_TABLE_NAME unset → throw at call time, no DynamoDB call', async () => {
      delete process.env.CONFIG_TABLE_NAME;
      await expect(getNftMapCutoff()).rejects.toThrow('CONFIG_TABLE_NAME');
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('DynamoDB error → throw (fail-closed)', async () => {
      mockSend.mockRejectedValueOnce(new Error('boom'));
      await expect(getNftMapCutoff()).rejects.toThrow('boom');
    });
  });

  describe('setNftMapCutoff', () => {
    it('expectedRevision 0 → first-create condition uses attribute_not_exists(#key), ALL_NEW', async () => {
      mockSend.mockResolvedValueOnce({
        Attributes: { cutoffEpochSec: 500, revision: 1, updatedAt: 500 },
      });
      const result = await setNftMapCutoff(500, 0);
      expect(result).toEqual({ cutoffEpochSec: 500, revision: 1, updatedAt: 500 });
      const cmd = mockSend.mock.calls[0][0];
      expect(cmd.__type).toBe('Update');
      expect(cmd.input.ConditionExpression).toContain('attribute_not_exists(#key)');
      expect(cmd.input.ReturnValues).toBe('ALL_NEW');
      expect(cmd.input.ExpressionAttributeNames).toEqual({
        '#key': 'key',
        '#revision': 'revision',
      });
      expect(cmd.input.ExpressionAttributeValues[':expectedRevision']).toBe(0);
      expect(cmd.input.ExpressionAttributeValues[':c']).toBe(500);
    });

    it('expectedRevision > 0 → revision-equality condition (no attribute_not_exists)', async () => {
      mockSend.mockResolvedValueOnce({
        Attributes: { cutoffEpochSec: 600, revision: 4, updatedAt: 600 },
      });
      await setNftMapCutoff(600, 3);
      const cmd = mockSend.mock.calls[0][0];
      expect(cmd.input.ConditionExpression).toBe('#revision = :expectedRevision');
      expect(cmd.input.ConditionExpression).not.toContain('attribute_not_exists');
    });

    it('ConditionalCheckFailed → CutoffRevisionConflictError', async () => {
      mockSend.mockRejectedValueOnce(
        Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' }),
      );
      await expect(setNftMapCutoff(1, 0)).rejects.toBeInstanceOf(CutoffRevisionConflictError);
    });

    it('ALL_NEW attributes missing/malformed → throw', async () => {
      mockSend.mockResolvedValueOnce({ Attributes: { cutoffEpochSec: 1 } });
      await expect(setNftMapCutoff(1, 0)).rejects.toThrow();
    });
  });
});
