import { mockEnv } from '@/test-utils/env';

// Capture the Command inputs so we can assert the S3 object Key.
const mockSend = jest.fn();
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: mockSend })),
  GetObjectCommand: jest.fn().mockImplementation((input) => ({ __type: 'get', input })),
  PutObjectCommand: jest.fn().mockImplementation((input) => ({ __type: 'put', input })),
}));

const ADDR_A = '0x1111111111111111111111111111111111111111';
const ADDR_B = '0x2222222222222222222222222222222222222222';

describe('s3-cache key namespacing', () => {
  let restoreFns: Array<() => void>;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    restoreFns = [];
    mockSend.mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
    });
  });
  afterEach(() => {
    restoreFns.forEach((fn) => fn());
  });

  function setEnv(env: Record<string, string | undefined>) {
    restoreFns.push(mockEnv(env));
  }

  /** Drive getCachedImage and return the S3 Key it requested. */
  async function keyFor(tokenId: string): Promise<string> {
    const { getCachedImage } = await import('../s3-cache');
    await getCachedImage(tokenId);
    return mockSend.mock.calls[0][0].input.Key as string;
  }

  it('namespaces by chainId and contract address, with no double slash (OG_S3_PREFIX="og/")', async () => {
    setEnv({
      OG_S3_BUCKET: 'bucket',
      OG_S3_PREFIX: 'og/',
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A,
    });
    expect(await keyFor('123')).toBe(`og/v2/137/${ADDR_A.toLowerCase()}/123.png`);
  });

  it('produces different keys for different chains (Amoy vs Polygon do not collide)', async () => {
    setEnv({ OG_S3_BUCKET: 'bucket', NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A });
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137' });
    const polygonKey = await keyFor('123');

    jest.clearAllMocks();
    restoreFns.push(mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002' }));
    const amoyKey = await keyFor('123');

    expect(polygonKey).toBe(`og/v2/137/${ADDR_A.toLowerCase()}/123.png`);
    expect(amoyKey).toBe(`og/v2/80002/${ADDR_A.toLowerCase()}/123.png`);
    expect(polygonKey).not.toBe(amoyKey);
  });

  it('produces different keys for different contracts on the same chain (redeploy ≠ stale cache)', async () => {
    setEnv({ OG_S3_BUCKET: 'bucket', NEXT_PUBLIC_CHAIN_ID: '137' });
    setEnv({ NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A });
    const keyA = await keyFor('123');

    jest.clearAllMocks();
    restoreFns.push(mockEnv({ NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_B }));
    const keyB = await keyFor('123');

    expect(keyA).not.toBe(keyB);
  });

  it('defaults the prefix to "og" when OG_S3_PREFIX is unset', async () => {
    setEnv({
      OG_S3_BUCKET: 'bucket',
      OG_S3_PREFIX: undefined,
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A,
    });
    expect(await keyFor('123')).toBe(`og/v2/137/${ADDR_A.toLowerCase()}/123.png`);
  });

  it('sanitizes non-numeric characters out of the tokenId', async () => {
    setEnv({
      OG_S3_BUCKET: 'bucket',
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A,
    });
    expect(await keyFor('123abc')).toBe(`og/v2/137/${ADDR_A.toLowerCase()}/123.png`);
  });

  it('is a no-op when OG_S3_BUCKET is unset', async () => {
    setEnv({
      OG_S3_BUCKET: undefined,
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A,
    });
    const { getCachedImage, putCachedImage, isS3Enabled } = await import('../s3-cache');
    expect(isS3Enabled()).toBe(false);
    expect(await getCachedImage('123')).toBeNull();
    await expect(putCachedImage('123', Buffer.from([1]))).resolves.toBeUndefined();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('put failure logs EXACTLY a fixed message + error name — no tokenId, no Error object (Issue #156 PR-A)', async () => {
    setEnv({
      OG_S3_BUCKET: 'bucket',
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ADDR_A,
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const s3Error = new Error('AccessDenied for og/v2/137/…/123.png');
    s3Error.name = 'AccessDenied';
    mockSend.mockRejectedValueOnce(s3Error);

    const { putCachedImage } = await import('../s3-cache');
    // Swallows the error (cache write is best-effort)…
    await expect(putCachedImage('123', Buffer.from([1]))).resolves.toBeUndefined();
    // …and the log carries only the fixed message + classification. The
    // tokenId reversibly encodes coordinates; the Error message can carry
    // raw keys/URLs — neither may reach server logs.
    expect(errorSpy).toHaveBeenCalledWith('Failed to cache OG image to S3:', 'AccessDenied');
    errorSpy.mockRestore();
  });
});
