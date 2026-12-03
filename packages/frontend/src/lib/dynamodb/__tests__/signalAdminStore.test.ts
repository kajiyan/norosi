/**
 * Issue #323 Phase 1 — deleteAllSignals (staging signal wipe primitive).
 *
 * Mocks the AWS SDK modules by hand (mirrors signalStore.test.ts) so importing the
 * module builds no real client. Tests drive a FAKE injected `client` plus injected
 * `now`/`sleep`, so the wall-clock budget and UnprocessedItems retry are exercised
 * deterministically with no real time.
 */

// server-only throws outside an RSC bundle; stub it for jsdom.
jest.mock('server-only', () => ({}));
jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: class {} }));
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: () => ({ send: async () => ({}) }) },
  ScanCommand: class {
    __type = 'Scan';
    constructor(public input: Record<string, any>) {}
  },
  BatchWriteCommand: class {
    __type = 'BatchWrite';
    constructor(public input: Record<string, any>) {}
  },
}));

const TABLE = 'test-signals';

type Key = { h3r8: string; signalId: string };
const keys = (n: number, prefix = 'sig'): Key[] =>
  Array.from({ length: n }, (_, i) => ({ h3r8: 'r8cell', signalId: `${prefix}${i}` }));
const asUnprocessed = (ks: Key[]) => ks.map((Key) => ({ DeleteRequest: { Key } }));

interface ScanResp {
  Items?: Key[];
  LastEvaluatedKey?: Record<string, unknown>;
  advanceTo?: number;
}
interface BatchResp {
  UnprocessedItems?: Record<string, Array<{ DeleteRequest: { Key: Key } }>>;
  advanceTo?: number;
}

/**
 * Fake DocumentClient. `clock.t` is the injected time; a response's `advanceTo`
 * bumps it (simulating elapsed time DURING that SDK call).
 */
function makeClient(clock: { t: number }, script: { scans: ScanResp[]; batches?: BatchResp[] }) {
  const scanCmds: any[] = [];
  const batchCmds: any[] = [];
  let si = 0;
  let bi = 0;
  const send = jest.fn(async (cmd: any) => {
    if (cmd.__type === 'Scan') {
      scanCmds.push(cmd);
      const r = script.scans[si++] ?? {};
      if (r.advanceTo != null) clock.t = r.advanceTo;
      return { Items: r.Items ?? [], LastEvaluatedKey: r.LastEvaluatedKey };
    }
    // BatchWrite
    batchCmds.push(cmd);
    const r = (script.batches && script.batches[bi++]) ?? {};
    if (r.advanceTo != null) clock.t = r.advanceTo;
    return { UnprocessedItems: r.UnprocessedItems };
  });
  return { client: { send } as any, scanCmds, batchCmds, send };
}

const batchKeysOf = (cmd: any): Key[] =>
  cmd.input.RequestItems[TABLE].map((w: any) => w.DeleteRequest.Key);

describe('deleteAllSignals (Issue #323 Phase 1)', () => {
  let deleteAllSignals: typeof import('@/lib/dynamodb/signalAdminStore').deleteAllSignals;

  beforeAll(() => {
    // Module throws at load if SIGNALS_TABLE_NAME is unset.
    process.env.SIGNALS_TABLE_NAME = TABLE;
    deleteAllSignals = require('@/lib/dynamodb/signalAdminStore').deleteAllSignals;
  });

  const noSleep = () => Promise.resolve();

  it('single page (<25) → one Scan, one BatchWrite, done:true', async () => {
    const clock = { t: 0 };
    const { client, scanCmds, batchCmds } = makeClient(clock, { scans: [{ Items: keys(10) }] });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep: noSleep });

    expect(res).toEqual({ deleted: 10, done: true, scannedPages: 1 });
    expect(scanCmds).toHaveLength(1);
    expect(batchCmds).toHaveLength(1);
    // marshalling: key-only projection, strong reads, plain-JS keys, first scan has no cursor.
    expect(scanCmds[0].input.ProjectionExpression).toBe('h3r8, signalId');
    expect(scanCmds[0].input.ConsistentRead).toBe(true);
    expect(scanCmds[0].input.Limit).toBe(100);
    expect(scanCmds[0].input.ExclusiveStartKey).toBeUndefined();
    expect(batchKeysOf(batchCmds[0])[0]).toEqual({ h3r8: 'r8cell', signalId: 'sig0' });
  });

  it('60 items chunk into 25 / 25 / 10', async () => {
    const clock = { t: 0 };
    const { client, batchCmds } = makeClient(clock, { scans: [{ Items: keys(60) }] });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep: noSleep });

    expect(res.deleted).toBe(60);
    expect(res.done).toBe(true);
    expect(batchCmds.map((c) => batchKeysOf(c).length)).toEqual([25, 25, 10]);
  });

  it('paginates: second Scan uses ExclusiveStartKey = page1 LastEvaluatedKey', async () => {
    const clock = { t: 0 };
    const le = { h3r8: 'r8cell', signalId: 'sig4' };
    const { client, scanCmds } = makeClient(clock, {
      scans: [{ Items: keys(5), LastEvaluatedKey: le }, { Items: keys(3, 'p2') }],
    });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep: noSleep });

    expect(res).toEqual({ deleted: 8, done: true, scannedPages: 2 });
    expect(scanCmds).toHaveLength(2);
    expect(scanCmds[1].input.ExclusiveStartKey).toEqual(le);
  });

  it('empty table → no BatchWrite, deleted:0, done:true (idempotent re-run)', async () => {
    const clock = { t: 0 };
    const { client, batchCmds } = makeClient(clock, { scans: [{ Items: [] }] });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep: noSleep });

    expect(res).toEqual({ deleted: 0, done: true, scannedPages: 1 });
    expect(batchCmds).toHaveLength(0);
  });

  it('UnprocessedItems subset → resends only leftovers, sleeps once, no double count', async () => {
    const clock = { t: 0 };
    const sleep = jest.fn(noSleep);
    const all = keys(5);
    const { client, batchCmds } = makeClient(clock, {
      scans: [{ Items: all }],
      batches: [{ UnprocessedItems: { [TABLE]: asUnprocessed(all.slice(0, 2)) } }, {}],
    });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep });

    expect(res).toEqual({ deleted: 5, done: true, scannedPages: 1 });
    expect(batchCmds).toHaveLength(2);
    expect(batchKeysOf(batchCmds[1])).toHaveLength(2); // only the 2 leftovers resent
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(200);
  });

  it('persistent UnprocessedItems → 3 sends, 2 sleeps, then throws', async () => {
    const clock = { t: 0 };
    const sleep = jest.fn(noSleep);
    const all = keys(3);
    const up = { UnprocessedItems: { [TABLE]: asUnprocessed(all) } };
    const { client, batchCmds } = makeClient(clock, {
      scans: [{ Items: all }],
      batches: [up, up, up],
    });

    await expect(deleteAllSignals({ client, now: () => clock.t, sleep })).rejects.toThrow(
      /unprocessed/i,
    );
    expect(batchCmds).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[200], [400]]);
  });

  it('partial success then budget hit before retry → counts processed, no resend, done:false', async () => {
    const clock = { t: 0 };
    const sleep = jest.fn(noSleep);
    const all = keys(5);
    const { client, batchCmds } = makeClient(clock, {
      scans: [{ Items: all }],
      // batch returns 2 unprocessed AND advances the clock past the deadline.
      batches: [{ UnprocessedItems: { [TABLE]: asUnprocessed(all.slice(0, 2)) }, advanceTo: 1500 }],
    });

    const res = await deleteAllSignals({ client, now: () => clock.t, sleep, budgetMs: 1000 });

    expect(res).toEqual({ deleted: 3, done: false, scannedPages: 1 }); // 5 - 2 processed
    expect(batchCmds).toHaveLength(1); // leftovers NOT resent
    expect(sleep).not.toHaveBeenCalled(); // would sleep past deadline → skipped
  });

  it('budget hit before the next Scan → keeps scannedPages, no second Scan', async () => {
    const clock = { t: 0 };
    const { client, scanCmds } = makeClient(clock, {
      // page 1 has a cursor (a 2nd page exists); its batch advances the clock past deadline.
      scans: [
        { Items: keys(3), LastEvaluatedKey: { h3r8: 'r8cell', signalId: 'sig2' } },
        { Items: keys(2) },
      ],
      batches: [{ advanceTo: 1500 }],
    });

    const res = await deleteAllSignals({
      client,
      now: () => clock.t,
      sleep: noSleep,
      budgetMs: 1000,
    });

    expect(res).toEqual({ deleted: 3, done: false, scannedPages: 1 });
    expect(scanCmds).toHaveLength(1); // second page never scanned
  });

  it('re-run self-drains: 1st call done:false, 2nd call done:true', async () => {
    // Call 1: budget-limited, drains page 1 then stops before page 2.
    const clock1 = { t: 0 };
    const call1 = makeClient(clock1, {
      scans: [
        { Items: keys(2), LastEvaluatedKey: { h3r8: 'r8cell', signalId: 'sig1' } },
        { Items: keys(2) },
      ],
      batches: [{ advanceTo: 1500 }],
    });
    const r1 = await deleteAllSignals({
      client: call1.client,
      now: () => clock1.t,
      sleep: noSleep,
      budgetMs: 1000,
    });
    expect(r1.done).toBe(false);

    // Call 2 (fresh): the table now only has the leftovers → completes.
    const clock2 = { t: 0 };
    const call2 = makeClient(clock2, { scans: [{ Items: keys(2, 'left') }] });
    const r2 = await deleteAllSignals({
      client: call2.client,
      now: () => clock2.t,
      sleep: noSleep,
    });
    expect(r2).toEqual({ deleted: 2, done: true, scannedPages: 1 });
  });
});
