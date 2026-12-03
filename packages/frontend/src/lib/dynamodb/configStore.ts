import 'server-only';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

/**
 * Issue #323 Phase 2 — 会場 NFT 表示 cutoff（セッション開始時刻）の read/write。
 *
 * 専用の DynamoDB config テーブル（`CONFIG_TABLE_NAME`）に単一項目を保持する:
 *   `{ key: 'nft-map-cutoff', cutoffEpochSec, revision, updatedAt }`
 * `cutoffEpochSec` / `updatedAt` は epoch 秒、`revision` は単調増加カウンタ（すべて整数・非負）。
 *
 * 固定ルール（計画 §設計上の固定ルール）:
 * - ルール7: `CONFIG_TABLE_NAME` は **module-load ではなく call-time** に検証する。signalStore が
 *   module 評価時に throw するのを踏襲すると、route の try/catch より前に import が失敗し
 *   「env 欠落 → 503」契約を満たせない（Next.js の route ロード自体が落ちる）。
 * - ルール2: 読みは **fail-closed**。エラーを 0 に握り潰さない。項目なし（正常な未設定）だけ
 *   0 を返し、env 欠落・不正レコード・例外は throw して route 側で 503 に変換する。
 * - ルール8: 書きは `expectedRevision` 必須の条件付き更新（optimistic concurrency）。
 */

const AWS_REGION = process.env.AWS_REGION || 'ap-northeast-1';

// module-scope singleton — テーブル名は含めない（call-time 検証、ルール7）。
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION }));

const CONFIG_KEY = 'nft-map-cutoff';

export interface NftMapCutoff {
  cutoffEpochSec: number;
  revision: number;
  updatedAt: number;
}

/** CAS 不一致（別の session-start が先に進めた / 別運用者と競合）を route が 409 に変換するための型付きエラー。 */
export class CutoffRevisionConflictError extends Error {
  constructor() {
    super('cutoff revision conflict');
    this.name = 'CutoffRevisionConflictError';
  }
}

/** `CONFIG_TABLE_NAME` を呼び出し時に検証（未設定は throw → route が 503）。 */
function requireConfigTableName(): string {
  const name = process.env.CONFIG_TABLE_NAME;
  if (!name) {
    throw new Error(
      'CONFIG_TABLE_NAME environment variable is required. ' +
        'Set it in .env.local for local dev, or use SST link for deployment.',
    );
  }
  return name;
}

function isSafeNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * 会場 NFT 表示 cutoff を **強整合性**で読む（全 Lambda が最新の書き込みを見る）。
 * - 項目なし → `{ 0, 0, 0 }`（セッション未開始の正常な未設定）。
 * - `CONFIG_TABLE_NAME` 未設定 / 不正レコード / DynamoDB 例外 → **throw**（fail-closed）。
 */
export async function getNftMapCutoff(): Promise<NftMapCutoff> {
  const TableName = requireConfigTableName();
  const res = await client.send(
    new GetCommand({ TableName, Key: { key: CONFIG_KEY }, ConsistentRead: true }),
  );
  if (!res.Item) {
    return { cutoffEpochSec: 0, revision: 0, updatedAt: 0 };
  }
  const { cutoffEpochSec, revision, updatedAt } = res.Item as Record<string, unknown>;
  if (
    !isSafeNonNegInt(cutoffEpochSec) ||
    !isSafeNonNegInt(revision) ||
    !isSafeNonNegInt(updatedAt)
  ) {
    throw new Error('config item is malformed (non-integer or negative fields)');
  }
  return { cutoffEpochSec, revision, updatedAt };
}

/**
 * cutoff を条件付き（optimistic concurrency）で更新し、新しい値を返す。
 * - `expectedRevision === 0` → 条件は `attribute_not_exists(#key) OR #revision = 0`。主キー
 *   不在（本当に項目全体が無い初回作成）を主眼に置く。revision は初回書き込みで 1 以上に
 *   なるため、`#revision = 0` 側は実データでは成立せず、実質「項目全体が無い時だけ許可」。
 *   revision 属性だけ欠けた壊れた項目を「新規」と誤認しない。
 * - `expectedRevision > 0` → 既存 `revision` 一致時のみ。
 * - 条件不一致は {@link CutoffRevisionConflictError}（route が 409）。
 *
 * `epochSec` / `expectedRevision` は呼び出し側で整数・非負を検証済みの前提。
 */
export async function setNftMapCutoff(
  epochSec: number,
  expectedRevision: number,
): Promise<NftMapCutoff> {
  const TableName = requireConfigTableName();
  const now = Math.floor(Date.now() / 1000);
  const conditionExpression =
    expectedRevision === 0
      ? 'attribute_not_exists(#key) OR #revision = :expectedRevision'
      : '#revision = :expectedRevision';
  try {
    const res = await client.send(
      new UpdateCommand({
        TableName,
        Key: { key: CONFIG_KEY },
        UpdateExpression: 'SET cutoffEpochSec = :c, updatedAt = :u ADD #revision :one',
        ConditionExpression: conditionExpression,
        ExpressionAttributeNames: { '#key': 'key', '#revision': 'revision' },
        ExpressionAttributeValues: {
          ':c': epochSec,
          ':u': now,
          ':one': 1,
          ':expectedRevision': expectedRevision,
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
    const attrs = (res.Attributes ?? {}) as Record<string, unknown>;
    if (
      !isSafeNonNegInt(attrs.cutoffEpochSec) ||
      !isSafeNonNegInt(attrs.revision) ||
      !isSafeNonNegInt(attrs.updatedAt)
    ) {
      throw new Error('ALL_NEW attributes missing or malformed after update');
    }
    return {
      cutoffEpochSec: attrs.cutoffEpochSec,
      revision: attrs.revision,
      updatedAt: attrs.updatedAt,
    };
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
      throw new CutoffRevisionConflictError();
    }
    throw err;
  }
}
