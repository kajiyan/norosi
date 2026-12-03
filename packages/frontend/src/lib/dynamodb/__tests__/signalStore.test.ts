/**
 * Issue #208 (Codex review): a child signal's TTL must be capped at its parent's
 * `expiresAt` so a descendant can never outlive its root. Combined with the create
 * route rejecting expired parents, that guarantees no new descendant can be created
 * under an expired root — which is what makes the cascade-cleanup's root-last delete
 * race-free. `computeSignalExpiresAt` encodes the cap.
 */

// Mock the AWS SDK so importing signalStore constructs no real client / hits no network.
// `mockPutCommands` records every PutCommand input so tests can assert what is WRITTEN to
// DynamoDB (the returned Signal alone can't prove the `expiredRootShard` marker reached the
// item). The `mock` prefix is required: jest hoists the jest.mock factory above imports, and
// babel-plugin-jest-hoist only lets the factory close over out-of-scope vars named `mock*`.
const mockPutCommands: Array<Record<string, any>> = [];
jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: class {} }));
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: () => ({
      send: async (cmd: any) => {
        if (cmd?.__type === 'Put') mockPutCommands.push(cmd.input);
        return {};
      },
    }),
  },
  PutCommand: class {
    __type = 'Put';
    constructor(public input: Record<string, any>) {}
  },
  QueryCommand: class {
    constructor(public input: Record<string, any>) {}
  },
  GetCommand: class {
    constructor(public input: Record<string, any>) {}
  },
}));

const TTL = 86400; // SIGNAL_TTL_SECONDS
const NOW = 1_000_000;

describe('computeSignalExpiresAt (child TTL cap — Issue #208)', () => {
  let computeSignalExpiresAt: (now: number, parentExpiresAt?: number) => number;

  beforeAll(() => {
    // signalStore throws at module load if SIGNALS_TABLE_NAME is unset, so require
    // it only after the env var is in place.
    process.env.SIGNALS_TABLE_NAME = 'test-signals';
    computeSignalExpiresAt = require('@/lib/dynamodb/signalStore').computeSignalExpiresAt;
  });

  it('no parent → full TTL from now', () => {
    expect(computeSignalExpiresAt(NOW)).toBe(NOW + TTL);
    expect(computeSignalExpiresAt(NOW, undefined)).toBe(NOW + TTL);
  });

  it('parent far in the future → full TTL (cap neither extends nor shortens)', () => {
    expect(computeSignalExpiresAt(NOW, NOW + TTL + 10_000)).toBe(NOW + TTL);
  });

  it('parent expiring sooner than now+TTL → capped at the parent', () => {
    const parent = NOW + 3600; // 1h left
    expect(computeSignalExpiresAt(NOW, parent)).toBe(parent);
    expect(computeSignalExpiresAt(NOW, parent)).toBeLessThan(NOW + TTL);
  });

  it('parent exactly at now+TTL → now+TTL (boundary)', () => {
    expect(computeSignalExpiresAt(NOW, NOW + TTL)).toBe(NOW + TTL);
  });

  it('a child never outlives its (already-near-expiry) parent', () => {
    const parent = NOW + 100;
    expect(computeSignalExpiresAt(NOW, parent)).toBeLessThanOrEqual(parent);
  });
});

describe('createSignal expired-parent race guard (Issue #208 Codex review)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mod: any;
  const baseParams = {
    latitude: 35_000_000,
    longitude: 139_000_000,
    quadrant: 0,
    h3r6: '861',
    h3r8: '881',
    h3r10: '8a1',
    h3r12: '8c1',
    message: 'hi',
    rootType: 'signal' as const,
  };

  beforeAll(() => {
    process.env.SIGNALS_TABLE_NAME = 'test-signals';
    mod = require('@/lib/dynamodb/signalStore');
  });

  it('rejects with ExpiredParentError when the parent already expired (capped <= now)', async () => {
    // parentExpiresAt in the distant past → computed expiresAt <= now → no dead write.
    await expect(
      mod.createSignal({
        ...baseParams,
        parentId: 'sig_p',
        parentType: 'signal',
        parentExpiresAt: 1,
      }),
    ).rejects.toBeInstanceOf(mod.ExpiredParentError);
  });

  it('self-root signal (no parent) → full TTL, no rejection', async () => {
    const sig = await mod.createSignal(baseParams);
    expect(sig.expiresAt).toBe(sig.createdAt + TTL);
    expect(sig.expiresAt).toBeGreaterThan(sig.createdAt);
  });

  it('live parent → child capped at the parent, still in the future', async () => {
    const soon = Math.floor(Date.now() / 1000) + 100; // ~100s of life left
    const sig = await mod.createSignal({
      ...baseParams,
      parentId: 'sig_p',
      parentType: 'signal',
      parentExpiresAt: soon,
    });
    expect(sig.expiresAt).toBe(soon);
    expect(sig.expiresAt).toBeGreaterThan(sig.createdAt);
  });
});

describe('createSignal expiredRootShard marker (Issue #249)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mod: any;
  const base = {
    latitude: 35_000_000,
    longitude: 139_000_000,
    quadrant: 0,
    h3r6: '861',
    h3r8: '881',
    h3r10: '8a1',
    h3r12: '8c1',
    message: 'hi',
  };

  beforeAll(() => {
    process.env.SIGNALS_TABLE_NAME = 'test-signals';
    mod = require('@/lib/dynamodb/signalStore');
  });

  beforeEach(() => {
    mockPutCommands.length = 0;
  });

  // The marker is the sparse key of the SignalCleanup rootExpiry-index. It must be set on
  // EXACTLY the cleanup-root set (rootType='signal' AND rootId===signalId, computed from the
  // RESOLVED rootId) so the writer stays in lockstep with the cleanup's index query.
  it('W1: self-root → Item.expiredRootShard = "signal", rootId === signalId', async () => {
    const sig = await mod.createSignal({ ...base, rootType: 'signal' });
    expect(mockPutCommands).toHaveLength(1);
    const written = mockPutCommands[0].Item;
    // PR-A (Issue #156 hardening): the raw-IP creatorFingerprint is gone —
    // no IP-derived value may be written to the beacon record.
    expect(written).not.toHaveProperty('creatorFingerprint');
    expect(written.expiredRootShard).toBe('signal');
    expect(written.rootId).toBe(written.signalId);
    expect(written.signalId).toBe(sig.signalId);
  });

  it('W2: signal child (rootId set) → NO marker (stays out of the sparse GSI)', async () => {
    const future = Math.floor(Date.now() / 1000) + 1000;
    await mod.createSignal({
      ...base,
      rootType: 'signal',
      rootId: 'root-1',
      parentId: 'root-1',
      parentType: 'signal',
      parentExpiresAt: future,
    });
    const written = mockPutCommands[0].Item;
    expect(written.rootId).toBe('root-1');
    expect(written.rootId).not.toBe(written.signalId);
    expect('expiredRootShard' in written).toBe(false);
  });

  it('W3: nft-rooted (rootType nft, rootId = nft id) → NO marker (out of cleanup scope)', async () => {
    await mod.createSignal({
      ...base,
      rootType: 'nft',
      rootId: 'nft-123',
      parentId: 'nft-123',
      parentType: 'nft',
    });
    const written = mockPutCommands[0].Item;
    expect(written.rootType).toBe('nft');
    expect(written.rootId).toBe('nft-123');
    expect('expiredRootShard' in written).toBe(false);
  });

  it('W4: self-root with rootId === "" resolves to rootId === signalId → marker present', async () => {
    await mod.createSignal({ ...base, rootType: 'signal', rootId: '' });
    const written = mockPutCommands[0].Item;
    expect(written.rootId).toBe(written.signalId);
    expect(written.expiredRootShard).toBe('signal');
  });
});
