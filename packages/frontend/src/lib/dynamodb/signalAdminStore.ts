import 'server-only';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } from '@aws-sdk/lib-dynamodb';

// Issue #323 Phase 1 — staging-only "wipe all ephemeral signals" primitive.
//
// Deliberately a SEPARATE module from `signalStore.ts` (the hot create/query path):
// keeping the destructive Scan + BatchWrite delete-all out of the module the
// `/api/signals` routes import means it can never be reached by accident from the
// normal flow. `import 'server-only'` bars it from any client bundle.
//
// Client/env boilerplate mirrors signalStore.ts:13-23 — same env var, same region
// fallback. In deployment SST injects SIGNALS_TABLE_NAME (sst.config.ts); for local
// dev set it in .env.local.
const TABLE_NAME_ENV = process.env.SIGNALS_TABLE_NAME;
if (!TABLE_NAME_ENV) {
  throw new Error(
    'SIGNALS_TABLE_NAME environment variable is required. ' +
      'Set it in .env.local for local dev, or use SST link for deployment.',
  );
}
// Non-optional binding: a module const's guard-narrowing is reset inside the nested
// delete functions, so bind explicitly as `string` for them.
const TABLE_NAME: string = TABLE_NAME_ENV;

const AWS_REGION = process.env.AWS_REGION || 'ap-northeast-1';
const defaultClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION }));

const BATCH_SIZE = 25; // DynamoDB BatchWriteItem hard limit (25 put/delete ops per call)
const MAX_UNPROCESSED_RETRIES = 2;
const DEFAULT_BUDGET_MS = 10_000; // direct/test default; the route passes its remaining budget
const DEFAULT_PAGE_LIMIT = 100;

/** The table's composite primary key — the only attributes a DeleteRequest needs. */
type SignalKey = { h3r8: string; signalId: string };

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface DeleteAllSignalsDeps {
  /** DynamoDB DocumentClient (default: module-level client). Injected in tests. */
  client?: DynamoDBDocumentClient;
  /** Wall-clock budget from the start of THIS call, in ms (default 10s). */
  budgetMs?: number;
  /** Clock source (default Date.now). Injected in tests for deterministic budget checks. */
  now?: () => number;
  /** Backoff sleep (default setTimeout). Injected in tests to avoid real delay. */
  sleep?: (ms: number) => Promise<void>;
  /** Scan page size (default 100). */
  pageLimit?: number;
}

export interface DeleteAllSignalsResult {
  /**
   * Count of DeleteRequests DynamoDB accepted this call (i.e. NOT returned as
   * UnprocessedItems). This is "successfully processed delete requests", not a
   * count of rows that physically existed — under concurrent TTL deletion or a
   * concurrent reset, a delete of an already-gone key still counts here.
   */
  deleted: number;
  /** True iff this call's Scan reached the end of the table within budget. */
  done: boolean;
  /** Scan pages consumed this call (structured-log only). */
  scannedPages: number;
}

interface BatchDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  deadline: number;
}

/**
 * BatchWrite-delete a chunk of ≤25 keys, retrying UnprocessedItems with
 * exponential backoff (mirrors packages/infra/functions/signal-cleanup.ts:60-99,
 * which lives in the infra package and can't be imported here).
 *
 * Returns `{ processed, budgetExhausted }`:
 *  - `processed` = DeleteRequests DynamoDB accepted (added only for what was NOT
 *    returned unprocessed, so retries never double-count).
 *  - `budgetExhausted` = the wall-clock deadline was hit; the caller stops and
 *    returns `done:false` (the operator re-runs the idempotent wipe).
 *
 * THROWS if items are still unprocessed after the final retry (throughput
 * exhaustion) so the route surfaces a 500 rather than a silent partial success.
 *
 * NOTE (optional future hardening): the deadline is only enforced BETWEEN SDK
 * calls, not during a single in-flight `send`. A hung Scan/BatchWrite could still
 * approach the 20s Lambda limit. Passing `AbortSignal.timeout(deadline - now())`
 * to each `send` would bound that too — guard `remaining <= 0` first (a 0ms signal
 * does not abort synchronously) and treat only AbortError/TimeoutError as
 * `budgetExhausted`, rethrowing real errors.
 */
async function batchDeleteWithRetry(
  client: DynamoDBDocumentClient,
  tableName: string,
  keys: SignalKey[],
  deps: BatchDeps,
): Promise<{ processed: number; budgetExhausted: boolean }> {
  const { now, sleep, deadline } = deps;
  let pending: SignalKey[] = keys;
  let processed = 0;

  for (let attempt = 0; attempt <= MAX_UNPROCESSED_RETRIES; attempt++) {
    if (now() >= deadline) return { processed, budgetExhausted: true };

    const result = await client.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableName]: pending.map((Key) => ({ DeleteRequest: { Key } })),
        },
      }),
    );

    const unprocessed = result.UnprocessedItems?.[tableName] ?? [];
    processed += pending.length - unprocessed.length;

    if (unprocessed.length === 0) return { processed, budgetExhausted: false };

    // Last attempt still has leftovers → permanent failure (throughput exhaustion).
    // Decided BEFORE the budget check so the "3 sends, 2 sleeps, then throw" contract
    // is timing-independent (a coincident deadline can't turn a hard failure into a
    // benign budgetExhausted).
    if (attempt === MAX_UNPROCESSED_RETRIES) {
      throw new Error(
        `deleteAllSignals: ${unprocessed.length} items still unprocessed after ` +
          `${MAX_UNPROCESSED_RETRIES} retries`,
      );
    }

    pending = unprocessed.map((req) => req.DeleteRequest!.Key as SignalKey);
    const delay = 200 * (attempt + 1);
    // Don't sleep past the deadline — bail now and let the caller re-run.
    if (now() + delay >= deadline) return { processed, budgetExhausted: true };
    await sleep(delay);
  }

  // Unreachable: the loop returns on success, throws on the last attempt, or returns
  // budgetExhausted.
  throw new Error('deleteAllSignals: batch delete loop fell through');
}

/**
 * Delete ALL signals from the SignalsTable — live AND expired (no expiry filter),
 * unlike the SignalCleanup cron which only removes expired roots.
 *
 * Bounded by a wall-clock budget so it stays under the ~20s CloudFront/OpenNext
 * Lambda request timeout. When it can't finish in budget it returns `done:false`;
 * because each delete shrinks the table, the caller simply re-runs the (idempotent)
 * operation and a fresh front-scan continues until `done:true`.
 *
 * `done:true` means "this call's Scan reached the tail", NOT "the table is now
 * empty" — concurrent creates during a wipe are possible (see the route's runbook).
 */
export async function deleteAllSignals(
  deps: DeleteAllSignalsDeps = {},
): Promise<DeleteAllSignalsResult> {
  const client = deps.client ?? defaultClient;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const pageLimit = deps.pageLimit ?? DEFAULT_PAGE_LIMIT;

  const deadline = now() + budgetMs;
  let deleted = 0;
  let scannedPages = 0;
  let cursor: Record<string, unknown> | undefined;

  do {
    // Check before each Scan. If we bail here, `cursor` is still truthy on entry
    // (or it's the very first page), so returning done:false is correct.
    if (now() >= deadline) return { deleted, done: false, scannedPages };

    const page = await client.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        // Key attributes only — a DeleteRequest needs nothing else. This trims bytes
        // transferred per page; it does NOT lower Scan-consumed RCU (DynamoDB bills on
        // the item sizes read from the table, not the projected attributes).
        ProjectionExpression: 'h3r8, signalId',
        // Strong reads so each page reflects the latest committed writes (no
        // eventually-consistent staleness). This does NOT give whole-table snapshot
        // isolation — concurrent creates can still slip in, so done:true means only
        // "this Scan reached the tail" (see the function doc + runbook).
        ConsistentRead: true,
        ExclusiveStartKey: cursor,
        Limit: pageLimit,
      }),
    );
    scannedPages += 1;

    const items = (page.Items ?? []) as SignalKey[];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const chunk = items.slice(i, i + BATCH_SIZE);
      const { processed, budgetExhausted } = await batchDeleteWithRetry(client, TABLE_NAME, chunk, {
        now,
        sleep,
        deadline,
      });
      deleted += processed;
      if (budgetExhausted) return { deleted, done: false, scannedPages };
    }

    cursor = page.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (cursor);

  return { deleted, done: true, scannedPages };
}
