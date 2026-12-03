/**
 * Issue #349 — wallet response-loss recovery.
 *
 * The MetaMask SDK can broadcast + mine a mint while the tx-hash response
 * never returns to the browser (metamask-sdk#979). These tests drive
 * useMintingLogic with a NEVER-settling `signedMint` and assert that the
 * on-chain watchdog settles the attempt from chain state alone:
 *   - minted on-chain  → success with the log-recovered hash, rejoining the
 *     existing hash-keyed receipt pipeline;
 *   - provably unmintable (deadline passed / superseded) → visible failure
 *     with WALLET_RESPONSE_LOST and a released submit lock (explicit retry);
 *   - fast path and late wallet settlement stay unaffected.
 */
import { renderHook, act } from '@testing-library/react';
import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  parseAbi,
  type ReplacementReturnType,
} from 'viem';
import { useMintingLogic } from '../useMintingLogic';
import { tracker } from '@/lib/analytics';

// wagmi — only the three hooks useMintingLogic consumes (same harness shape
// as useMintingLogic.test.tsx, plus getBlockNumber/getLogs for the watchdog).
let mockAccountState: { address: string | undefined; isConnected: boolean } = {
  address: '0xabc0000000000000000000000000000000000000',
  isConnected: true,
};
let mockReceiptState: {
  data?: { transactionHash: `0x${string}`; status: 'success' | 'reverted' };
  isSuccess: boolean;
  isLoading: boolean;
  isError: boolean;
  error?: Error;
};
let mockWaitParameters: {
  chainId?: number;
  hash?: `0x${string}`;
  onReplaced?: (replacement: ReplacementReturnType) => void;
};
const mockRefetchReceipt = jest.fn().mockResolvedValue({});
const mockGetTransactionReceipt = jest.fn();
const mockGetTransaction = jest.fn();
const mockGetBlock = jest.fn();
const mockReadContract = jest.fn();
const mockGetBlockNumber = jest.fn();
const mockGetLogs = jest.fn();
const mockPublicClient = {
  getTransactionReceipt: mockGetTransactionReceipt,
  getTransaction: mockGetTransaction,
  getBlock: mockGetBlock,
  readContract: mockReadContract,
  getBlockNumber: mockGetBlockNumber,
  getLogs: mockGetLogs,
};
jest.mock('wagmi', () => ({
  createConfig: jest.fn((c) => c),
  http: jest.fn((u) => ({ url: u })),
  createStorage: jest.fn((c) => c),
  useAccount: () => mockAccountState,
  useWaitForTransactionReceipt: (parameters: typeof mockWaitParameters) => {
    mockWaitParameters = parameters;
    return { ...mockReceiptState, refetch: mockRefetchReceipt };
  },
  usePublicClient: () => mockPublicClient,
}));

const mockCheckTokenExists = jest.fn();
const mockSignedMint = jest.fn();
const mockSignedMintWithChain = jest.fn();
const mockVerifyNonce = jest.fn();
const mockResetWrite = jest.fn();
jest.mock('@/hooks/useNorosi', () => ({
  useNorosi: () => ({
    signedMint: mockSignedMint,
    signedMintWithChain: mockSignedMintWithChain,
    checkTokenExists: mockCheckTokenExists,
    verifyNonce: mockVerifyNonce,
    isPending: false,
    isConfirming: false,
    isConfirmed: false,
    error: null,
    reset: mockResetWrite,
  }),
}));

jest.mock('@/lib/auth/authSessionFence', () => ({
  getAuthSessionGeneration: () => 0,
  invalidateAuthSessionIfCurrent: () => true,
}));

const mockGetFreshAuthStatus = jest.fn();
jest.mock('@/lib/auth/authStatusClient', () => ({
  getFreshAuthStatusForUserAction: () => mockGetFreshAuthStatus(),
}));

const mockAddToast = jest.fn();
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));

// Fixed signature payload: scaled 35000000/139000000 → deterministic
// tokenId 350000000139000000; deadline far future unless the safe-block
// timestamp mock says otherwise.
jest.mock('@/lib/validation/apiSchemas', () => ({
  parseSignatureResponse: () => ({
    success: true,
    data: {
      signature: '0xsig',
      h3Values: { h3r6: 'a', h3r8: 'b', h3r10: 'c', h3r12: 'd' },
      computedColorIndex: 5,
      colorIndexSource: 'weather',
      computedElevation: 10,
      elevationSource: 'gsi',
      scaledLatitude: 35000000,
      scaledLongitude: 139000000,
      scaledElevation: 10,
      nonce: '0',
      deadline: '9999999999',
    },
  }),
  formatZodError: () => 'err',
}));

const RECIPIENT = '0xabc0000000000000000000000000000000000000' as `0x${string}`;
const RECOVERED_HASH = `0x${'a'.repeat(64)}` as `0x${string}`;
const ORIGINAL_HASH = `0x${'1'.repeat(64)}` as `0x${string}`;
const TOKEN_ID = BigInt('350000000139000000');
const erc721ErrorAbi = parseAbi(['error ERC721NonexistentToken(uint256 tokenId)']);
const ownerAbsentError = () =>
  new ContractFunctionRevertedError({
    abi: erc721ErrorAbi,
    functionName: 'ownerOf',
    data: encodeErrorResult({
      abi: erc721ErrorAbi,
      errorName: 'ERC721NonexistentToken',
      args: [TOKEN_ID],
    }),
  });

/** Chain says the recipient's mint landed; the Transfer log yields the hash. */
const mockMintedChainState = () => {
  mockGetBlock.mockResolvedValue({ number: BigInt(100), timestamp: BigInt(500) });
  mockReadContract.mockImplementation(({ functionName }: { functionName: string }) => {
    if (functionName === 'nonces') return Promise.resolve(BigInt(1));
    if (functionName === 'ownerOf') return Promise.resolve(RECIPIENT);
    return Promise.reject(new Error('unexpected contract read'));
  });
  mockGetLogs.mockResolvedValue([{ transactionHash: RECOVERED_HASH }]);
  // The recovered transaction's calldata carries OUR signature ('0xsig' from
  // the apiSchemas mock), proving the log belongs to this signed payload.
  mockGetTransaction.mockResolvedValue({ input: '0x1234sig5678' });
};

/** Chain says the deadline passed with nothing minted and the nonce unspent. */
const mockExpiredChainState = () => {
  mockGetBlock.mockResolvedValue({ number: BigInt(100), timestamp: BigInt('10000000000') });
  mockReadContract.mockImplementation(({ functionName }: { functionName: string }) => {
    if (functionName === 'nonces') return Promise.resolve(BigInt(0));
    if (functionName === 'ownerOf') return Promise.reject(ownerAbsentError());
    return Promise.reject(new Error('unexpected contract read'));
  });
};

describe('useMintingLogic — wallet response loss (#349)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: false,
      error: undefined,
    };
    mockWaitParameters = {};
    mockRefetchReceipt.mockClear();
    mockGetTransactionReceipt.mockReset();
    mockGetTransaction.mockReset();
    mockGetBlock.mockReset();
    mockReadContract.mockReset();
    mockGetBlockNumber.mockReset();
    mockGetBlockNumber.mockResolvedValue(BigInt(100));
    mockGetLogs.mockReset();
    mockGetLogs.mockResolvedValue([]);
    mockSignedMint.mockReset();
    mockSignedMintWithChain.mockReset();
    mockVerifyNonce.mockReset();
    mockVerifyNonce.mockResolvedValue(true);
    mockCheckTokenExists.mockReset();
    mockCheckTokenExists.mockResolvedValue(false);
    mockGetFreshAuthStatus.mockReset();
    mockGetFreshAuthStatus.mockResolvedValue({ state: 'authenticated', address: RECIPIENT });
    mockResetWrite.mockReset();
    mockAddToast.mockReset();
    mockAccountState = { address: RECIPIENT, isConnected: true };
    window.dataLayer = [];
    localStorage.clear();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never;
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('recovers a lost wallet response into a TERMINAL success without any receipt round-trip', async () => {
    mockSignedMint.mockReturnValue(new Promise(() => {})); // response never arrives
    mockMintedChainState();

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      const pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      await jest.advanceTimersByTimeAsync(15_000); // first watchdog probe
      outcome = await pending;
    });

    expect(outcome).toMatchObject({ success: true, hash: RECOVERED_HASH, recovered: true });
    // The stuck write mutation is detached so NorosiMint's isPending gate
    // cannot stay locked forever (Codex P2).
    expect(mockResetWrite).toHaveBeenCalled();
    // The watchdog's proof (safe-block ownerOf + signature-verified mint log)
    // is terminal: success is settled directly.
    expect(result.current.transactionConfirmation).toEqual({
      originalHash: RECOVERED_HASH,
      transactionHash: RECOVERED_HASH,
    });
    expect(result.current.transactionFailure).toBeNull();
    expect(result.current.transactionStatusUnknown).toBeNull();
    // No pending hash / submit lock survives, and exactly one wallet write.
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
    expect(result.current.loadingStage).toBe('idle');
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    // The receipt watcher was never armed with the recovered hash, so a later
    // transient receipt RPC failure can never demote this success (the
    // superseded checks are always true for a landed mint).
    expect(mockWaitParameters.hash).toBeUndefined();

    // Past the 30s/60s reconcile timers: no receipt reads, no state change.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(70_000);
    });
    expect(mockGetTransactionReceipt).not.toHaveBeenCalled();
    expect(mockGetTransaction).toHaveBeenCalledTimes(1); // signature check only
    expect(result.current.transactionConfirmation).toEqual({
      originalHash: RECOVERED_HASH,
      transactionHash: RECOVERED_HASH,
    });
    expect(result.current.transactionFailure).toBeNull();
  });

  it('fails visibly with WALLET_RESPONSE_LOST and releases the lock when the deadline passed unminted', async () => {
    mockSignedMint.mockReturnValue(new Promise(() => {}));
    mockExpiredChainState();
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      const pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      await jest.advanceTimersByTimeAsync(15_000);
      outcome = await pending;
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'WALLET_RESPONSE_LOST' });
    expect(result.current.loadingStage).toBe('idle');
    expect(result.current.pendingTxHash).toBeNull();
    // The submit lock is released so the user can retry EXPLICITLY.
    expect(result.current.isBusy).toBe(false);
    // Codex P2: the fence passed to signedMint must now report the attempt as
    // invalid, so a write promise still stalled in its pre-wallet phase can
    // never reach the wallet after the watchdog settled this attempt.
    const writeFence = mockSignedMint.mock.calls[0][1] as () => boolean;
    expect(writeFence()).toBe(false);
    // The stuck write mutation is detached on the loss path too, so the
    // NorosiMint surface can actually offer the explicit retry.
    expect(mockResetWrite).toHaveBeenCalled();

    const mintErrors = trackSpy.mock.calls.filter((c) => c[0] === 'mint_error');
    expect(mintErrors).toHaveLength(1);
    expect(mintErrors[0][1]).toMatchObject({ error_type: 'WALLET_RESPONSE_LOST' });
    expect(mockAddToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('did not report the transaction result'),
      }),
    );
  });

  it('fast path: a prompt wallet response wins the race and the watchdog never probes', async () => {
    mockSignedMint.mockResolvedValue(ORIGINAL_HASH);

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: true, hash: ORIGINAL_HASH });
    expect(outcome!.recovered).toBeUndefined();
    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    // The mutation settled normally — no reset on the fast path.
    expect(mockResetWrite).not.toHaveBeenCalled();

    // Past the watchdog's 15s first-probe delay but before #340's own 30s
    // receipt reconcile timer: a live watchdog would have probed by now.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(20_000);
    });
    expect(mockGetBlock).not.toHaveBeenCalled();
    expect(mockGetLogs).not.toHaveBeenCalled();
  });

  it('a failed start-block capture skips the watchdog without touching the normal mint path', async () => {
    // Codex P1: without a suspension-immune anchor the scan could miss the
    // mint forever, so no watchdog is created at all (status-quo behavior).
    mockGetBlockNumber.mockRejectedValue(new Error('rpc blip'));
    mockSignedMint.mockResolvedValue(ORIGINAL_HASH);

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: true, hash: ORIGINAL_HASH });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(20_000);
    });
    expect(mockGetBlock).not.toHaveBeenCalled();
  });

  it('a late wallet rejection after recovery neither corrupts state nor surfaces an error', async () => {
    let rejectWrite: (reason: unknown) => void = () => {};
    mockSignedMint.mockReturnValue(
      new Promise((_, reject) => {
        rejectWrite = reject;
      }),
    );
    mockMintedChainState();

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    await act(async () => {
      const pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      await jest.advanceTimersByTimeAsync(15_000);
      await pending;
    });
    expect(result.current.transactionConfirmation).toEqual({
      originalHash: RECOVERED_HASH,
      transactionHash: RECOVERED_HASH,
    });
    const toastCallsAfterRecovery = mockAddToast.mock.calls.length;

    // The user finally hits "reject" in the wallet minutes later.
    await act(async () => {
      rejectWrite(new Error('User rejected the request'));
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(result.current.transactionConfirmation).toEqual({
      originalHash: RECOVERED_HASH,
      transactionHash: RECOVERED_HASH,
    });
    expect(result.current.transactionFailure).toBeNull();
    expect(mockAddToast.mock.calls.length).toBe(toastCallsAfterRecovery);
  });
});
