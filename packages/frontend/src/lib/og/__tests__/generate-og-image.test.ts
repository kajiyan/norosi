import { mockEnv } from '@/test-utils/env';

// resvg-js is a native module — mock it. render().asPng() returns PNG magic bytes.
jest.mock('@resvg/resvg-js', () => ({
  Resvg: jest.fn().mockImplementation(() => ({
    render: () => ({
      asPng: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    }),
  })),
}));

// Stub the font helper so this suite (which jest.resetModules() per test) never
// re-evaluates the ~12MB fonts.embedded.json. Real font loading is covered by
// og-fonts.test.ts and og-render.smoke.test.ts. (Issue #184)
jest.mock('../og-fonts', () => ({
  NOTO_FAMILY: 'Noto Sans JP',
  getOgFontOptions: jest.fn().mockResolvedValue({
    loadSystemFonts: false,
    fontFiles: [],
    defaultFontFamily: 'Noto Sans JP',
  }),
}));

// Mock only the network entrypoints the SUT uses; spread the real module so the
// error classes the SUT imports (BaseError, ContractFunctionRevertedError,
// TimeoutError, …) stay real and `instanceof` works in classifyTokenUriError.
// chainUtils imports viem/chains (a different module) and stays real too, so
// getChain() returns real chain objects.
jest.mock('viem', () => {
  const actual = jest.requireActual('viem');
  return { ...actual, createPublicClient: jest.fn(), http: jest.fn() };
});

// Error definition viem needs to decode the OZ ERC-721 revert in fixtures.
const ERC721_NONEXISTENT_ABI = [
  { type: 'error', name: 'ERC721NonexistentToken', inputs: [{ name: 'tokenId', type: 'uint256' }] },
] as const;

const REAL = '0x1111111111111111111111111111111111111111';
const ZERO = '0x0000000000000000000000000000000000000000';
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function tokenUriWith(image: string): string {
  const json = JSON.stringify({ image });
  return `data:application/json;base64,${Buffer.from(json).toString('base64')}`;
}

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400"/></svg>';
const BASE64_SVG_IMAGE = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;

describe('generateOgImage', () => {
  let restoreFns: Array<() => void>;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    restoreFns = [];
  });
  afterEach(() => {
    restoreFns.forEach((fn) => fn());
  });

  function setEnv(env: Record<string, string | undefined>) {
    restoreFns.push(mockEnv(env));
  }

  async function setup(image = BASE64_SVG_IMAGE) {
    // `viem` here is the mocked module = { ...realViem, createPublicClient, http }.
    // Cast the network fns to jest.Mock; the real error classes / encoders are
    // reachable on the same object (same identity the SUT imported).
    const viem = (await import('viem')) as unknown as {
      createPublicClient: jest.Mock;
      http: jest.Mock;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [key: string]: any;
    };
    const readContract = jest.fn().mockResolvedValue(tokenUriWith(image));
    viem.createPublicClient.mockReturnValue({ readContract });
    viem.http.mockReturnValue('TRANSPORT');
    const mod = await import('../generate-og-image');
    return {
      viem,
      readContract,
      generateOgImage: mod.generateOgImage,
      OgTokenNotFoundError: mod.OgTokenNotFoundError,
      OgTransientError: mod.OgTransientError,
    };
  }

  const MAINNET_ENV = {
    NEXT_PUBLIC_CHAIN_ID: '80002',
    NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
    RPC_URL: 'https://x',
  };

  it('uses the Polygon mainnet chain + RPC_URL + env contract when CHAIN_ID=137', async () => {
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
      RPC_URL: 'https://polygon-mainnet.example/v2/key',
    });
    const { viem, readContract, generateOgImage } = await setup();

    const png = await generateOgImage('123');

    expect(viem.createPublicClient).toHaveBeenCalledTimes(1);
    expect(viem.createPublicClient.mock.calls[0][0].chain.id).toBe(137);
    expect(viem.http).toHaveBeenCalledWith('https://polygon-mainnet.example/v2/key', {
      timeout: 15_000,
    });
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: REAL, functionName: 'tokenURI', args: [BigInt(123)] }),
    );
    expect(Array.from(png.subarray(0, 4))).toEqual(PNG_MAGIC);
  });

  it('uses the Amoy chain when CHAIN_ID=80002', async () => {
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '80002',
      NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
      RPC_URL: 'https://polygon-amoy.example/v2/key',
    });
    const { viem, generateOgImage } = await setup();
    await generateOgImage('5');
    expect(viem.createPublicClient.mock.calls[0][0].chain.id).toBe(80002);
  });

  it('falls back to the chain default RPC (keyless public) and warns when RPC_URL is unset', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '80002',
      NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
      RPC_URL: undefined,
    });
    const { viem, generateOgImage } = await setup();

    await generateOgImage('1');

    // http(undefined) reads through the chain's default RPC — PUBLIC_RPC_URLS, not viem's.
    expect(viem.http).toHaveBeenCalledWith(undefined, { timeout: 15_000 });
    expect(viem.createPublicClient.mock.calls[0][0].chain.rpcUrls.default.http).toEqual([
      'https://polygon-amoy-bor-rpc.publicnode.com',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('RPC_URL not set'));
    warn.mockRestore();
  });

  it('rejects on a mainnet deployment whose contract is unset/zero (no Amoy fallback)', async () => {
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '137',
      NEXT_PUBLIC_CONTRACT_ADDRESS: ZERO,
      RPC_URL: 'https://x',
    });
    const { generateOgImage } = await setup();
    await expect(generateOgImage('1')).rejects.toThrow(/No contract address for chain 137/);
  });

  it('decodes a raw <svg> image field in tokenURI', async () => {
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '80002',
      NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
      RPC_URL: 'https://x',
    });
    const { generateOgImage } = await setup(SVG); // image is a raw <svg ...> string
    const png = await generateOgImage('1');
    expect(Array.from(png.subarray(0, 4))).toEqual(PNG_MAGIC);
  });

  it('throws on an unexpected image format in tokenURI', async () => {
    setEnv({
      NEXT_PUBLIC_CHAIN_ID: '80002',
      NEXT_PUBLIC_CONTRACT_ADDRESS: REAL,
      RPC_URL: 'https://x',
    });
    const { generateOgImage } = await setup('https://example.com/not-a-data-uri.png');
    await expect(generateOgImage('1')).rejects.toThrow(/Unexpected image format/);
  });

  it('maps an ERC721NonexistentToken revert to OgTokenNotFoundError', async () => {
    setEnv(MAINNET_ENV);
    const { viem, readContract, generateOgImage, OgTokenNotFoundError } = await setup();

    // Build the wrapped error viem produces: ContractFunctionExecutionError whose
    // cause is a ContractFunctionRevertedError carrying the decoded errorName.
    const data = viem.encodeErrorResult({
      abi: ERC721_NONEXISTENT_ABI,
      errorName: 'ERC721NonexistentToken',
      args: [BigInt(999)],
    });
    const reverted = new viem.ContractFunctionRevertedError({
      abi: ERC721_NONEXISTENT_ABI,
      data,
      functionName: 'tokenURI',
    });
    expect(reverted.data?.errorName).toBe('ERC721NonexistentToken');
    const wrapped = new viem.ContractFunctionExecutionError(reverted, {
      abi: ERC721_NONEXISTENT_ABI,
      functionName: 'tokenURI',
    });
    readContract.mockRejectedValueOnce(wrapped);

    await expect(generateOgImage('999')).rejects.toBeInstanceOf(OgTokenNotFoundError);
  });

  it('maps a transient RPC failure (TimeoutError) to OgTransientError', async () => {
    setEnv(MAINNET_ENV);
    const { viem, readContract, generateOgImage, OgTransientError } = await setup();

    const timeout = new viem.TimeoutError({ body: {}, url: 'https://rpc.example' });
    const wrapped = new viem.ContractFunctionExecutionError(timeout, {
      abi: ERC721_NONEXISTENT_ABI,
      functionName: 'tokenURI',
    });
    readContract.mockRejectedValueOnce(wrapped);

    await expect(generateOgImage('1')).rejects.toBeInstanceOf(OgTransientError);
  });

  it('rethrows an unexpected (non-revert, non-transient) error unchanged', async () => {
    setEnv(MAINNET_ENV);
    const { readContract, generateOgImage, OgTokenNotFoundError, OgTransientError } = await setup();

    readContract.mockRejectedValueOnce(new Error('boom'));

    const err = await generateOgImage('1').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(OgTokenNotFoundError);
    expect(err).not.toBeInstanceOf(OgTransientError);
    expect(err.message).toBe('boom');
  });

  it('throws when the outer tokenURI exceeds the byte cap', async () => {
    setEnv(MAINNET_ENV);
    // ~800 KB raw SVG → base64(JSON) tokenURI > 1 MB cap.
    const huge = `<svg ${'a'.repeat(800_000)}/>`;
    const { generateOgImage } = await setup(huge);
    await expect(generateOgImage('1')).rejects.toThrow(/tokenURI exceeds maximum size/);
  });

  it('throws when the decoded SVG exceeds the byte cap (outer payload still under cap)', async () => {
    setEnv(MAINNET_ENV);
    // ~520 KB raw SVG: base64(JSON) stays < 1 MB so the outer cap passes, but the
    // decoded SVG exceeds MAX_SVG_BYTES (512 KB).
    const big = `<svg ${'a'.repeat(520_000)}/>`;
    const { generateOgImage } = await setup(big);
    await expect(generateOgImage('1')).rejects.toThrow(/Decoded SVG exceeds maximum size/);
  });

  it('throws when tokenURI is not a data:application/json;base64 URI', async () => {
    setEnv(MAINNET_ENV);
    const { readContract, generateOgImage } = await setup();
    readContract.mockResolvedValueOnce('not-a-data-uri');
    await expect(generateOgImage('1')).rejects.toThrow(/Unexpected tokenURI format/);
  });

  it('throws when the tokenURI JSON image field is not a string', async () => {
    setEnv(MAINNET_ENV);
    const { readContract, generateOgImage } = await setup();
    const json = JSON.stringify({ image: 12345 });
    readContract.mockResolvedValueOnce(
      `data:application/json;base64,${Buffer.from(json).toString('base64')}`,
    );
    await expect(generateOgImage('1')).rejects.toThrow(/no string "image" field/);
  });
});
