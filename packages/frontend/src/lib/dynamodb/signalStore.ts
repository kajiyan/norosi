import { randomBytes } from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  GetCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { type Signal, SIGNAL_TTL_SECONDS } from '@/types';

// SST Resource Linking: `link: [signalsTable]` auto-injects at deploy time.
// For local dev without `sst dev`, set SIGNALS_TABLE_NAME in .env.local.
const TABLE_NAME = process.env.SIGNALS_TABLE_NAME;
if (!TABLE_NAME) {
  throw new Error(
    'SIGNALS_TABLE_NAME environment variable is required. ' +
      'Set it in .env.local for local dev, or use SST link for deployment.',
  );
}

const AWS_REGION = process.env.AWS_REGION || 'ap-northeast-1';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION }));

/**
 * Cap a child signal's TTL at its parent's expiry so a descendant can NEVER
 * outlive its root. The create route only lets you chain to a parent whose
 * `expiresAt` is still in the future (getSignal returns null past expiry), so by
 * induction every descendant's `expiresAt <= root.expiresAt`. Once a root expires,
 * all descendants are expired too → no parent is acceptable → no new descendant
 * can be created under that root. That makes the cascade-cleanup's subtree query
 * complete and the (root-last) delete race-free — closing the concurrent-create
 * TOCTOU flagged in the Issue #208 Codex review.
 */
export function computeSignalExpiresAt(now: number, parentExpiresAt?: number): number {
  const base = now + SIGNAL_TTL_SECONDS;
  return parentExpiresAt != null ? Math.min(base, parentExpiresAt) : base;
}

/**
 * Thrown by `createSignal` when the parent expired between the route's `getSignal`
 * validation and the write, so the capped `expiresAt` is no longer in the future.
 * The route maps this to the same 404 as an already-expired parent (rather than
 * writing a dead, read-invisible row that the cascade would have to mop up).
 */
export class ExpiredParentError extends Error {
  constructor() {
    super('Parent signal expired before the child could be created');
    this.name = 'ExpiredParentError';
  }
}

export class SignalIdempotencyConflictError extends Error {
  constructor() {
    super('Idempotency key was already used for a different signal payload');
    this.name = 'SignalIdempotencyConflictError';
  }
}

export class SignalIdempotencyResultGoneError extends Error {
  constructor() {
    super('The signal recorded for this idempotency key is no longer available');
    this.name = 'SignalIdempotencyResultGoneError';
  }
}

type CreateSignalParams = Omit<Signal, 'signalId' | 'createdAt' | 'expiresAt' | 'colorIndex'> & {
  /**
   * The parent signal's `expiresAt` when chaining to a `'signal'` parent. Caps
   * this child's TTL so a descendant never outlives its root (see
   * `computeSignalExpiresAt`). Omitted for self-root or NFT-rooted signals.
   */
  parentExpiresAt?: number;
};

interface SignalIdempotencyMarker {
  schemaVersion: 1;
  keyDigest: string;
  payloadHash: string;
  signalH3r8: string;
  signalId: string;
  expiresAt: number;
}

function getIdempotencyTableName(): string {
  const tableName = process.env.SIGNAL_IDEMPOTENCY_TABLE_NAME;
  if (!tableName) {
    throw new Error(
      'SIGNAL_IDEMPOTENCY_TABLE_NAME environment variable is required. ' +
        'Set it in .env.local for local dev, or use SST link for deployment.',
    );
  }
  return tableName;
}

function buildSignal(params: CreateSignalParams, now: number): Signal {
  const signalId = `sig_${now}_${randomBytes(6).toString('hex')}`;

  // If this signal is its own root (no parent or rootId is empty),
  // set rootId to the generated signalId.
  const rootId = params.rootId || signalId;

  const signal: Signal = {
    signalId,
    latitude: params.latitude,
    longitude: params.longitude,
    quadrant: params.quadrant,
    h3r6: params.h3r6,
    h3r8: params.h3r8,
    h3r10: params.h3r10,
    h3r12: params.h3r12,
    message: params.message,
    colorIndex: 13,
    ...(params.parentId !== undefined ? { parentId: params.parentId } : {}),
    ...(params.parentType !== undefined ? { parentType: params.parentType } : {}),
    rootId,
    rootType: params.rootType,
    createdAt: now,
    expiresAt: computeSignalExpiresAt(now, params.parentExpiresAt),
  };

  // Race guard: if the parent expired between the route's getSignal() check and
  // now, the cap can land at/below `now`. Don't write an already-dead row.
  if (signal.expiresAt <= now) {
    throw new ExpiredParentError();
  }

  return signal;
}

function signalItem(signal: Signal): Signal & { expiredRootShard?: 'signal' } {
  // Issue #249: sparse marker for the SignalCleanup `rootExpiry-index`. Set ONLY on a
  // cleanup-root. Idempotent and non-idempotent writes must use the same item shape.
  const isCleanupRoot = signal.rootType === 'signal' && signal.rootId === signal.signalId;
  return {
    ...signal,
    ...(isCleanupRoot ? { expiredRootShard: 'signal' as const } : {}),
  };
}

/**
 * Create a new signal in DynamoDB
 */
export async function createSignal(params: CreateSignalParams): Promise<Signal> {
  const now = Math.floor(Date.now() / 1000);
  const signal = buildSignal(params, now);

  await client.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: signalItem(signal),
    }),
  );

  return signal;
}

async function getSignalInternal(
  h3r8: string,
  signalId: string,
  consistentRead: boolean,
  now: number,
): Promise<Signal | null> {
  const response = await client.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { h3r8, signalId },
      ...(consistentRead ? { ConsistentRead: true } : {}),
      ProjectionExpression: SIGNAL_PROJECTION,
    }),
  );

  if (!response.Item) return null;

  const signal = response.Item as Signal;
  // DynamoDB TTL deletion is asynchronous, so expiry is always enforced here.
  if (typeof signal.expiresAt !== 'number' || signal.expiresAt <= now) return null;
  return signal;
}

/**
 * Resolve a prior POST attempt before validating mutable parent state.
 *
 * `null` means no live marker exists. A live marker with another payload is a
 * conflict, while a marker whose Signal was administratively removed is terminal:
 * silently creating a replacement would violate the one-key/one-result contract.
 */
export async function findIdempotentSignal(
  keyDigest: string,
  payloadHash: string,
): Promise<Signal | null> {
  const now = Math.floor(Date.now() / 1000);
  const response = await client.send(
    new GetCommand({
      TableName: getIdempotencyTableName(),
      Key: { keyDigest },
      ConsistentRead: true,
    }),
  );

  if (!response.Item) return null;

  const marker = response.Item as Partial<SignalIdempotencyMarker>;
  if (
    marker.schemaVersion !== 1 ||
    typeof marker.expiresAt !== 'number' ||
    typeof marker.payloadHash !== 'string' ||
    typeof marker.signalH3r8 !== 'string' ||
    typeof marker.signalId !== 'string'
  ) {
    throw new Error('Malformed signal idempotency marker');
  }

  // TTL removal can lag. Once the logical lifetime ends, the old key may be
  // reused and the conditional transaction below can replace the stale row.
  if (marker.expiresAt <= now) return null;
  if (marker.payloadHash !== payloadHash) {
    throw new SignalIdempotencyConflictError();
  }

  // Read the source-of-truth Signal instead of returning a duplicate payload
  // stored in the marker. This detects staging/admin resets and avoids a ghost
  // success response for a row that no longer exists.
  const signal = await getSignalInternal(marker.signalH3r8, marker.signalId, true, now);
  if (!signal) {
    throw new SignalIdempotencyResultGoneError();
  }
  return signal;
}

/**
 * Atomically create a Signal and its signal-specific idempotency marker.
 *
 * If DynamoDB reports an ambiguous failure (including a response lost after
 * commit), a strong marker read recovers the committed result. No error is
 * assumed to mean "duplicate" without that read.
 */
export async function createSignalIdempotently(
  params: CreateSignalParams,
  idempotency: { keyDigest: string; payloadHash: string },
): Promise<{ signal: Signal; replayed: boolean }> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const signal = buildSignal(params, now);
    const marker: SignalIdempotencyMarker = {
      schemaVersion: 1,
      keyDigest: idempotency.keyDigest,
      payloadHash: idempotency.payloadHash,
      signalH3r8: signal.h3r8,
      signalId: signal.signalId,
      expiresAt: signal.expiresAt,
    };

    await client.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE_NAME,
              Item: signalItem(signal),
              ConditionExpression: 'attribute_not_exists(h3r8) AND attribute_not_exists(signalId)',
            },
          },
          {
            Put: {
              TableName: getIdempotencyTableName(),
              Item: marker,
              ConditionExpression: 'attribute_not_exists(keyDigest) OR #expiresAt <= :now',
              ExpressionAttributeNames: { '#expiresAt': 'expiresAt' },
              ExpressionAttributeValues: { ':now': now },
            },
          },
        ],
      }),
    );
    return { signal, replayed: false };
  } catch (createError) {
    const committed = await findIdempotentSignal(idempotency.keyDigest, idempotency.payloadHash);
    if (committed) return { signal: committed, replayed: true };
    throw createError;
  }
}

// Projection for query results — excludes internal fields (e.g. expiredRootShard)
const SIGNAL_PROJECTION =
  'signalId, latitude, longitude, quadrant, h3r6, h3r8, h3r10, h3r12, message, colorIndex, parentId, parentType, rootId, rootType, createdAt, expiresAt';

/**
 * Query signals by H3 r8 cells (GSI: h3r8-expiresAt-index)
 * Used for medium-to-high zoom levels (detail area queries)
 */
export async function querySignalsByH3R8(h3Cells: string[]): Promise<Signal[]> {
  const now = Math.floor(Date.now() / 1000);

  const responses = await Promise.all(
    h3Cells.map((cell) =>
      client.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          IndexName: 'h3r8-expiresAt-index',
          KeyConditionExpression: 'h3r8 = :cell AND expiresAt > :now',
          ExpressionAttributeValues: {
            ':cell': cell,
            ':now': now,
          },
          ProjectionExpression: SIGNAL_PROJECTION,
          Limit: 50,
        }),
      ),
    ),
  );

  return responses.flatMap((r) => (r.Items as Signal[]) ?? []).slice(0, 200);
}

/**
 * Query signals by H3 r6 cells (GSI: h3r6-expiresAt-index)
 * Used for low zoom levels (wider area queries)
 */
export async function querySignalsByH3R6(h3Cells: string[]): Promise<Signal[]> {
  const now = Math.floor(Date.now() / 1000);

  const responses = await Promise.all(
    h3Cells.map((cell) =>
      client.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          IndexName: 'h3r6-expiresAt-index',
          KeyConditionExpression: 'h3r6 = :cell AND expiresAt > :now',
          ExpressionAttributeValues: {
            ':cell': cell,
            ':now': now,
          },
          ProjectionExpression: SIGNAL_PROJECTION,
          Limit: 100,
        }),
      ),
    ),
  );

  return responses.flatMap((r) => (r.Items as Signal[]) ?? []).slice(0, 200);
}

/**
 * Get a single signal by its composite key
 */
export async function getSignal(h3r8: string, signalId: string): Promise<Signal | null> {
  const now = Math.floor(Date.now() / 1000);
  return getSignalInternal(h3r8, signalId, false, now);
}
