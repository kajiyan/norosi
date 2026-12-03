/** @jest-environment node */
import * as fs from 'node:fs';

const mockReadContract = jest.fn();
const mockCreatePublicClient = jest.fn((..._args: unknown[]) => ({
  readContract: mockReadContract,
}));

jest.mock('node:fs');

// Spread the real viem so `http` builds a real transport and error classes stay
// real (the #155 no-fallback pin constructs a real ContractFunctionZeroDataError),
// overriding only createPublicClient.
jest.mock('viem', () => {
  const actual = jest.requireActual('viem');
  return {
    ...actual,
    createPublicClient: (...args: unknown[]) => mockCreatePublicClient(...args),
  };
});

import { POLYGON_MANIFEST_PATH, resolveExpectedSigner } from '../resolveExpectedSigner';

const ON_CHAIN = '0x3333333333333333333333333333333333333333';
const MANIFEST = '0x1111111111111111111111111111111111111111';
const CONTRACT = '0x' + 'a'.repeat(40);

const mockExistsSync = fs.existsSync as unknown as jest.Mock;
const mockReadFileSync = fs.readFileSync as unknown as jest.Mock;

function manifestPresent(addr: string | null) {
  mockExistsSync.mockReturnValue(addr !== null);
  mockReadFileSync.mockReturnValue(JSON.stringify(addr ? { authorizedSigner: addr } : {}));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('resolveExpectedSigner (Issue #177)', () => {
  it('resolves the manifest path to packages/contracts/deployments/deployment-polygon-latest.json', () => {
    expect(POLYGON_MANIFEST_PATH).toMatch(
      /packages\/contracts\/deployments\/deployment-polygon-latest\.json$/,
    );
  });

  it('manifest-only: reads the polygon manifest and skips RPC when env is absent', async () => {
    manifestPresent(MANIFEST);
    const res = await resolveExpectedSigner({});
    expect(res).toEqual({
      onChain: null,
      manifest: MANIFEST,
      rpcError: expect.stringContaining('PROD_ALCHEMY_SERVER_KEY'),
    });
    // path assertion (4-up resolution regression guard)
    expect(mockExistsSync).toHaveBeenCalledWith(POLYGON_MANIFEST_PATH);
    expect(mockReadFileSync).toHaveBeenCalledWith(POLYGON_MANIFEST_PATH, 'utf8');
    expect(mockCreatePublicClient).not.toHaveBeenCalled();
  });

  it('rpc-only: reads on-chain authorizedSigner when manifest is absent', async () => {
    manifestPresent(null);
    mockReadContract.mockResolvedValueOnce(ON_CHAIN);
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res).toEqual({ onChain: ON_CHAIN, manifest: null });
  });

  it('ContractFunctionZeroDataError → functionMissing (hard-fail signal), NOT owner() fallback (#155)', async () => {
    manifestPresent(MANIFEST);
    const { ContractFunctionZeroDataError } = jest.requireActual('viem');
    mockReadContract.mockRejectedValueOnce(
      new ContractFunctionZeroDataError({ functionName: 'authorizedSigner' }),
    );
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res.onChain).toBeNull();
    expect(res.manifest).toBe(MANIFEST);
    expect(res.functionMissing).toBe(true);
    expect(res.rpcError).toMatch(/authorizedSigner\(\) missing/);
    // ONE readContract call: a second would mean an owner() fallback crept back in.
    expect(mockReadContract).toHaveBeenCalledTimes(1);
  });

  it('WRAPPED ContractFunctionExecutionError(ZeroDataError) is also classified functionMissing (#155)', async () => {
    // Production shape: readContract wraps the cause in ContractFunctionExecutionError;
    // the ZeroDataError is reachable only via the cause chain (walk). A plain
    // instanceof check would miss it and misclassify as a transient RPC error.
    manifestPresent(MANIFEST);
    const { ContractFunctionZeroDataError, ContractFunctionExecutionError } =
      jest.requireActual('viem');
    const wrapped = new ContractFunctionExecutionError(
      new ContractFunctionZeroDataError({ functionName: 'authorizedSigner' }),
      {
        abi: [
          {
            type: 'function',
            name: 'authorizedSigner',
            stateMutability: 'view',
            inputs: [],
            outputs: [{ name: '', type: 'address' }],
          },
        ],
        contractAddress: CONTRACT as `0x${string}`,
        functionName: 'authorizedSigner',
        args: [],
      },
    );
    mockReadContract.mockRejectedValueOnce(wrapped);
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res.functionMissing).toBe(true);
    expect(mockReadContract).toHaveBeenCalledTimes(1);
  });

  it('both sources present and agreeing', async () => {
    manifestPresent(ON_CHAIN);
    mockReadContract.mockResolvedValueOnce(ON_CHAIN);
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res).toEqual({ onChain: ON_CHAIN, manifest: ON_CHAIN });
  });

  it('both sources present and disagreeing (resolver returns both; verdict decided elsewhere)', async () => {
    manifestPresent(MANIFEST);
    mockReadContract.mockResolvedValueOnce(ON_CHAIN);
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res).toEqual({ onChain: ON_CHAIN, manifest: MANIFEST });
  });

  it('none: no manifest and no RPC env', async () => {
    manifestPresent(null);
    const res = await resolveExpectedSigner({});
    expect(res.onChain).toBeNull();
    expect(res.manifest).toBeNull();
    expect(res.rpcError).toBeDefined();
  });

  it('generic RPC error: onChain null with sanitized rpcError, manifest still returned', async () => {
    manifestPresent(MANIFEST);
    mockReadContract.mockRejectedValueOnce(new Error('rpc down'));
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: 'k',
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res.onChain).toBeNull();
    expect(res.manifest).toBe(MANIFEST);
    // sanitized: only the error class name, never the raw message
    expect(res.rpcError).toMatch(/^RPC read failed/);
    // transient errors must NOT carry the hard-fail signal (#155)
    expect(res.functionMissing).toBeUndefined();
  });

  it('does NOT leak PROD_ALCHEMY_SERVER_KEY in rpcError when the RPC error embeds the URL', async () => {
    manifestPresent(MANIFEST);
    const SECRET = 'SUPER_SECRET_ALCHEMY_KEY';
    mockReadContract.mockRejectedValueOnce(
      new Error(`HTTP request failed.\nURL: https://polygon-mainnet.g.alchemy.com/v2/${SECRET}`),
    );
    const res = await resolveExpectedSigner({
      PROD_ALCHEMY_SERVER_KEY: SECRET,
      POLYGON_CONTRACT_ADDRESS: CONTRACT,
    });
    expect(res.onChain).toBeNull();
    expect(res.rpcError).toBeDefined();
    expect(res.rpcError).not.toContain(SECRET);
  });
});
