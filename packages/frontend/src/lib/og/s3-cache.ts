import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getChainId } from '@/lib/chain/chainUtils';
import { getActiveContractAddress } from '@/lib/chain/activeContract';
import { OG_RENDER_VERSION } from './version';

let client: S3Client | null = null;

function getBucket(): string | undefined {
  return process.env.OG_S3_BUCKET;
}

function getClient(): S3Client | null {
  if (!getBucket()) return null;
  if (!client) {
    client = new S3Client({ region: process.env.OG_S3_REGION || 'ap-northeast-1' });
  }
  return client;
}

function key(tokenId: string): string {
  // Defense-in-depth: strip any path traversal characters
  const safe = tokenId.replace(/[^0-9]/g, '');
  const prefix = (process.env.OG_S3_PREFIX || 'og').replace(/\/+$/, '');
  // Namespace by chain AND contract address so Amoy/Polygon — and same-chain
  // contract redeploys — never collide on the same numeric token id (Issue #174).
  // Uses the same contract OG generation reads, so the cache key matches the image.
  const addressLower = getActiveContractAddress().toLowerCase();
  // Render version segment (Issue #184): bumping OG_RENDER_VERSION makes every token a
  // cache miss so the new renderer output is generated instead of the stale object.
  return `${prefix}/${OG_RENDER_VERSION}/${getChainId()}/${addressLower}/${safe}.png`;
}

export async function getCachedImage(tokenId: string): Promise<Buffer | null> {
  const s3 = getClient();
  if (!s3) return null;

  try {
    // key() resolves the active contract and may throw on a misconfigured
    // mainnet deployment — keep it inside try so it degrades to a cache miss.
    const res = await s3.send(new GetObjectCommand({ Bucket: getBucket(), Key: key(tokenId) }));
    if (!res.Body) return null;
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}

export async function putCachedImage(tokenId: string, png: Buffer): Promise<void> {
  const s3 = getClient();
  if (!s3) return;

  try {
    // putCachedImage is fire-and-forget (not awaited by the route), so key()
    // must stay inside try — an unhandled rejection would otherwise escape.
    await s3.send(
      new PutObjectCommand({
        Bucket: getBucket(),
        Key: key(tokenId),
        Body: png,
        ContentType: 'image/png',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
  } catch (error) {
    // Fixed message + error classification only — the tokenId reversibly
    // encodes exact coordinates and must not enter server logs (Issue #156 PR-A).
    console.error(
      'Failed to cache OG image to S3:',
      error instanceof Error ? error.name : 'UnknownError',
    );
  }
}

export function isS3Enabled(): boolean {
  return !!getBucket();
}
