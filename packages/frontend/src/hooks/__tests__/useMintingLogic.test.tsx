import { renderHook, act, waitFor } from '@testing-library/react';
import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  parseAbi,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type ReplacementReturnType,
} from 'viem';
import { useMintingLogic } from '../useMintingLogic';
import { tracker } from '@/lib/analytics';
import { getChainId } from '@/lib/chain/chainUtils';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

// wagmi — only the three hooks useMintingLogic consumes.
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
let mockPublicClientOptions: { chainId?: number } | undefined;
const mockRefetchReceipt = jest.fn().mockResolvedValue({});
const mockGetTransactionReceipt = jest.fn();
const mockGetTransaction = jest.fn();
const mockGetBlock = jest.fn();
const mockReadContract = jest.fn();
const mockPublicClient = {
  getTransactionReceipt: mockGetTransactionReceipt,
  getTransaction: mockGetTransaction,
  getBlock: mockGetBlock,
  readContract: mockReadContract,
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
  usePublicClient: (options: { chainId?: number }) => {
    mockPublicClientOptions = options;
    return mockPublicClient;
  },
}));

// Contract layer. mint_submitted fires right BEFORE checkTokenExists, so making
// the pre-check report an existing token lets the mint fail AFTER the user has
// committed — exactly the "proceeded but did not succeed" funnel we want to capture.
const mockCheckTokenExists = jest.fn();
const mockSignedMint = jest.fn();
const mockSignedMintWithChain = jest.fn();
const mockVerifyNonce = jest.fn();
jest.mock('@/hooks/useNorosi', () => ({
  useNorosi: () => ({
    signedMint: mockSignedMint,
    signedMintWithChain: mockSignedMintWithChain,
    checkTokenExists: mockCheckTokenExists,
    checkTransactionExists: jest.fn().mockResolvedValue(true),
    verifyNonce: mockVerifyNonce,
    isPending: false,
    isConfirming: false,
    isConfirmed: false,
    error: null,
  }),
}));

const mockInvalidateAuthSessionIfCurrent = jest.fn((expected?: number) => {
  void expected;
  return true;
});
const mockGetAuthSessionGeneration = jest.fn(() => 0);
jest.mock('@/lib/auth/authSessionFence', () => ({
  getAuthSessionGeneration: () => mockGetAuthSessionGeneration(),
  invalidateAuthSessionIfCurrent: (expected: number) =>
    mockInvalidateAuthSessionIfCurrent(expected),
}));

// B2: the mint pre-flight asks the authoritative status client (server /api/auth/status),
// not the local hint.
const mockGetFreshAuthStatus = jest.fn();
jest.mock('@/lib/auth/authStatusClient', () => ({
  getFreshAuthStatusForUserAction: () => mockGetFreshAuthStatus(),
}));

// Stable toast mock so tests can assert the auth path shows NO generic toast
// (the modal dialog is the surface for AUTH_REQUIRED).
const mockAddToast = jest.fn();
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));

jest.mock('@/lib/experiment/useExperimentCondition', () => ({
  useExperimentCondition: () => ({ condition: null }),
}));

// Bypass the real Zod parse — return a valid signature payload so handleMint
// reaches the mint_submitted line; `computedColorIndex` flows into the event.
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

describe('useMintingLogic — mint funnel events', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: false,
      error: undefined,
    };
    mockWaitParameters = {};
    mockPublicClientOptions = undefined;
    mockRefetchReceipt.mockClear();
    mockGetTransactionReceipt.mockReset();
    mockGetTransaction.mockReset();
    mockGetBlock.mockReset();
    mockGetBlock.mockRejectedValue(new Error('safe block unavailable'));
    mockReadContract.mockReset();
    mockSignedMint.mockReset();
    mockSignedMintWithChain.mockReset();
    mockVerifyNonce.mockReset();
    mockVerifyNonce.mockResolvedValue(true);
    mockAccountState = {
      address: '0xabc0000000000000000000000000000000000000',
      isConnected: true,
    };
    mockCheckTokenExists.mockReset();
    mockGetFreshAuthStatus.mockReset();
    // Default: authenticated for the SAME wallet useAccount() reports (L10) — the mint gate
    // now rejects an authenticated session whose address differs from the connected wallet.
    mockGetFreshAuthStatus.mockResolvedValue({
      state: 'authenticated',
      address: '0xabc0000000000000000000000000000000000000',
    });
    mockInvalidateAuthSessionIfCurrent.mockReset();
    mockInvalidateAuthSessionIfCurrent.mockReturnValue(true);
    mockGetAuthSessionGeneration.mockReset();
    mockGetAuthSessionGeneration.mockReturnValue(0);
    mockAddToast.mockReset();
    window.dataLayer = [];
    localStorage.clear();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('fires mint_submitted once after a valid signature, even when the mint then fails', async () => {
    // Valid signature obtained → mint_submitted → on-chain pre-check reports the
    // token already exists → the mint fails (mint_error). mint_submitted must
    // still have fired, capturing the "proceeded but did not succeed" funnel.
    mockCheckTokenExists.mockResolvedValue(true);
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    await act(async () => {
      await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    const submitted = trackSpy.mock.calls.filter((c) => c[0] === 'mint_submitted');
    expect(submitted).toHaveLength(1);
    expect(submitted[0][1]).toMatchObject({
      mint_type: 'new',
      color_index: 5,
      has_reference: false,
    });
    // Funnel completeness: the failure after submission is recorded as mint_error.
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_error')).toBe(true);

    trackSpy.mockRestore();
  });

  it('does not fire mint_submitted when the signature request fails before commit', async () => {
    // API returns non-OK → handleMint throws before the signature is parsed, so
    // the user never reached the commit point: no mint_submitted (only mint_error).
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ message: 'boom' }),
    }) as never;
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    await act(async () => {
      await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(trackSpy.mock.calls.filter((c) => c[0] === 'mint_submitted')).toHaveLength(0);

    trackSpy.mockRestore();
  });

  // PR1B-AUTH: a rejected/stale auth session is a re-auth prompt, not a mint failure.
  type MintOutcome =
    | {
        success: boolean;
        error?: string;
        errorCode?: string;
        retryIssue?: RetryableHttpClientFailure;
      }
    | undefined;

  it('aborts with AUTH_REQUIRED (no analytics) and invalidates this tab when the server says unauthenticated', async () => {
    // B2: the authoritative status is "unauthenticated" → handleMint aborts BEFORE the
    // signature request and prompts re-auth (not a mint failure).
    mockGetFreshAuthStatus.mockResolvedValue({
      state: 'unauthenticated',
      authReason: 'no_session',
    });
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_submitted')).toBe(false);
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_error')).toBe(false);
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(0);
    // The re-auth prompt is the modal dialog — no generic error toast.
    expect(mockAddToast).not.toHaveBeenCalled();

    trackSpy.mockRestore();
  });

  it('aborts with AUTH_UNAVAILABLE (hold + retry) when the status service is temporarily unavailable', async () => {
    // B2: 429/5xx/offline → temporarily_unavailable. Hold the mint (no signature request),
    // do NOT prompt re-auth or clear the session — a retryable warning, not a failure.
    mockGetFreshAuthStatus.mockResolvedValue({ state: 'temporarily_unavailable' });
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_submitted')).toBe(false);
    // temporarily_unavailable is NOT an auth-error → current auth state is held.
    expect(mockInvalidateAuthSessionIfCurrent).not.toHaveBeenCalled();

    trackSpy.mockRestore();
  });

  it('propagates an exact status retry issue without adding a second hook-local gate', async () => {
    const issue: RetryableHttpClientFailure = {
      status: 429,
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Authentication status is temporarily unavailable.',
      incident: { source: 'server-header', id: '11111111-1111-4111-8111-111111111111' },
      requiresManualRetry: true,
      retry: {
        afterSeconds: 5,
        retryAtClientMs: Date.now() + 5_000,
        displayAtMs: Date.now() + 5_000,
      },
    };
    mockGetFreshAuthStatus.mockResolvedValue({
      state: 'temporarily_unavailable',
      retryIssue: issue,
    });
    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let first: MintOutcome;
    let second: MintOutcome;
    await act(async () => {
      first = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      second = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(first).toMatchObject({
      success: false,
      errorCode: 'AUTH_UNAVAILABLE',
      retryIssue: issue,
    });
    expect(second).toMatchObject({ success: false, retryIssue: issue });
    // The real authStatusClient owns the route-wide deadline. This unit replaces it
    // with a mock, so both explicit submits consult that single authority.
    expect(mockGetFreshAuthStatus).toHaveBeenCalledTimes(2);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('aborts with AUTH_REQUIRED when the authenticated session belongs to a different wallet', async () => {
    // Account switched in-tab: the server session is still authenticated but for the PREVIOUS
    // address. Proceeding would 401 at /api/signature (address-mismatch) — the gate rejects it
    // as a pre-flight re-auth instead, before any signature request.
    mockGetFreshAuthStatus.mockResolvedValue({
      state: 'authenticated',
      address: '0x1111111111111111111111111111111111111111',
    });
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_submitted')).toBe(false);
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_error')).toBe(false);
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(0);
    expect(mockAddToast).not.toHaveBeenCalled();

    trackSpy.mockRestore();
  });

  it('maps a signature 401 to AUTH_REQUIRED (not the opaque "Invalid input") and invalidates this tab', async () => {
    // Hint says authenticated, but the server cookie is gone (the 7/24 incident).
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'AUTHENTICATION_FAILED' }),
    }) as never;
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
    expect(res?.error).not.toBe('Invalid input. Please check your data.');
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_submitted')).toBe(false);
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_error')).toBe(false);
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(0);
    expect(mockAddToast).not.toHaveBeenCalled();

    trackSpy.mockRestore();
  });

  it('uses the generation adopted during a shared authoritative preflight for a later 401', async () => {
    // AuthProvider and the mint gate can await the same in-flight /status request. Provider
    // adopts its authenticated result and advances the lifecycle generation before handleMint
    // resumes. The following signature 401 still belongs to that adopted authority and must
    // surface AUTH_REQUIRED instead of being discarded against the entry-time generation.
    let generation = 0;
    mockGetAuthSessionGeneration.mockImplementation(() => generation);
    mockGetFreshAuthStatus.mockImplementation(async () => {
      generation = 1;
      return {
        state: 'authenticated',
        address: '0xabc0000000000000000000000000000000000000',
      };
    });
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'AUTHENTICATION_FAILED' }),
    }) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(1);
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('cancels when the live wallet changes while authoritative preflight is pending', async () => {
    let resolveStatus!: (value: { state: 'authenticated'; address: string }) => void;
    mockGetFreshAuthStatus.mockReturnValue(
      new Promise((resolve) => {
        resolveStatus = resolve;
      }),
    );

    const { result, rerender } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let pending!: ReturnType<typeof result.current.handleMint>;
    act(() => {
      pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    mockAccountState = {
      address: '0x1111111111111111111111111111111111111111',
      isConnected: true,
    };
    rerender();

    let res: MintOutcome;
    await act(async () => {
      resolveStatus({
        state: 'authenticated',
        address: '0xabc0000000000000000000000000000000000000',
      });
      res = await pending;
    });

    expect(res).toEqual({ success: false, cancelled: true });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockInvalidateAuthSessionIfCurrent).not.toHaveBeenCalled();
  });

  it('suppresses a late signature error after the live wallet changes without a caller fence', async () => {
    let rejectSignature!: (reason?: unknown) => void;
    global.fetch = jest.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectSignature = reject;
        }),
    ) as never;
    const trackSpy = jest.spyOn(tracker, 'track');

    // NorosiMint calls handleMint without isStillValid, so only the hook's live-wallet fence
    // can keep an old network error out of the newly connected wallet's UI/analytics.
    const { result, rerender } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let pending!: ReturnType<typeof result.current.handleMint>;
    act(() => {
      pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));

    mockAccountState = {
      address: '0x1111111111111111111111111111111111111111',
      isConnected: true,
    };
    rerender();

    let res: MintOutcome;
    await act(async () => {
      rejectSignature(new Error('offline'));
      res = await pending;
    });

    expect(res).toEqual({ success: false, cancelled: true });
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(trackSpy.mock.calls.some((call) => call[0] === 'mint_error')).toBe(false);
    expect(mockInvalidateAuthSessionIfCurrent).not.toHaveBeenCalled();
    trackSpy.mockRestore();
  });

  it('does not invalidate a newer auth lifecycle when an old signature 401 arrives late', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'AUTHENTICATION_FAILED' }),
    }) as never;
    mockInvalidateAuthSessionIfCurrent.mockReturnValue(false);

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toEqual({ success: false, cancelled: true });
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(0);
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('classifies a 401 with a non-JSON / empty body as AUTH_REQUIRED (no body-parse dependency)', async () => {
    // Edge/CDN error pages, truncated bodies: response.json() rejects. The 401 must still
    // be classified via status BEFORE the body is parsed.
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    }) as never;
    const trackSpy = jest.spyOn(tracker, 'track');

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
    expect(res?.error).not.toBe('Invalid input. Please check your data.');
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_submitted')).toBe(false);
    expect(trackSpy.mock.calls.some((c) => c[0] === 'mint_error')).toBe(false);
    expect(mockInvalidateAuthSessionIfCurrent).toHaveBeenCalledWith(0);
    expect(mockAddToast).not.toHaveBeenCalled();

    trackSpy.mockRestore();
  });

  it('parses signature 503 once and waits for an explicit post-deadline submit', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const response503 = {
      ok: false,
      status: 503,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'retry-after'
            ? '5'
            : name.toLowerCase() === 'x-request-id'
              ? '22222222-2222-4222-8222-222222222222'
              : null,
      },
      text: jest.fn().mockResolvedValue(
        JSON.stringify({
          error: 'SERVICE_UNAVAILABLE',
          requestId: '22222222-2222-4222-8222-222222222222',
        }),
      ),
    };
    const response401 = { ok: false, status: 401 };
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response503)
      .mockResolvedValueOnce(response401) as never;
    const firstHook = renderHook(() => useMintingLogic({ type: 'basic' }));
    const secondHook = renderHook(() => useMintingLogic({ type: 'chain' }));

    try {
      let first: MintOutcome;
      let blocked: MintOutcome;
      await act(async () => {
        first = await firstHook.result.current.handleMint({
          latitude: 35,
          longitude: 139,
          text: 'hi',
        });
        blocked = await secondHook.result.current.handleMint({
          latitude: 35,
          longitude: 139,
          text: 'hi',
          refTokenId: '1',
        });
      });

      expect(first).toMatchObject({
        success: false,
        errorCode: 'API_ERROR',
        retryIssue: {
          status: 503,
          retry: { retryAtClientMs: 1_005_000 },
        },
      });
      expect(blocked?.retryIssue).toBe(first?.retryIssue);
      expect(response503.text).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(mockGetFreshAuthStatus).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_005_000);
      expect(global.fetch).toHaveBeenCalledTimes(1);

      let afterDeadline: MintOutcome;
      await act(async () => {
        afterDeadline = await secondHook.result.current.handleMint({
          latitude: 35,
          longitude: 139,
          text: 'hi',
          refTokenId: '1',
        });
      });
      expect(afterDeadline).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(mockGetFreshAuthStatus).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('classifies a non-401/429 error whose body is JSON null as API_ERROR (no null deref)', async () => {
    // response.json() can RESOLVE to null (a body of literal `null`). The non-OK
    // handler must not deref `errorData.details` on null (a TypeError there would
    // misclassify a plain server error as UNKNOWN_ERROR) — it stays on API_ERROR.
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => null,
    }) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));

    let res: MintOutcome;
    await act(async () => {
      res = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(res).toMatchObject({ success: false, errorCode: 'API_ERROR' });
  });
});

describe('useMintingLogic — submitted transaction receipt lifecycle', () => {
  const originalFetch = global.fetch;
  const ORIGINAL_HASH = `0x${'1'.repeat(64)}` as `0x${string}`;
  const REPLACEMENT_HASH = `0x${'2'.repeat(64)}` as `0x${string}`;
  const erc721ErrorAbi = parseAbi(['error ERC721NonexistentToken(uint256 tokenId)']);

  const renderSubmittedMint = async (hash = ORIGINAL_HASH) => {
    mockSignedMint.mockResolvedValueOnce(hash);
    const rendered = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof rendered.result.current.handleMint>>;
    await act(async () => {
      outcome = await rendered.result.current.handleMint({
        latitude: 35,
        longitude: 139,
        text: 'receipt',
      });
    });
    expect(outcome).toMatchObject({ success: true, hash });
    expect(rendered.result.current.pendingTxHash).toBe(hash);
    return rendered;
  };

  const replacement = (
    reason: 'repriced' | 'cancelled' | 'replaced',
    status: 'success' | 'reverted',
    transactionHash = REPLACEMENT_HASH,
  ) =>
    ({
      reason,
      replacedTransaction: { hash: ORIGINAL_HASH },
      transaction: { hash: transactionHash },
      transactionReceipt: { transactionHash, status },
    }) as unknown as ReplacementReturnType;

  const ownerAbsentError = () =>
    new ContractFunctionRevertedError({
      abi: erc721ErrorAbi,
      functionName: 'ownerOf',
      data: encodeErrorResult({
        abi: erc721ErrorAbi,
        errorName: 'ERC721NonexistentToken',
        args: [BigInt('350000000139000000')],
      }),
    });

  const mockUnchangedContractSnapshot = (timestamp: bigint) => {
    mockGetBlock.mockResolvedValue({ number: BigInt(123), timestamp });
    mockReadContract.mockImplementation(
      ({ functionName }: { functionName: string; blockNumber?: bigint }) => {
        if (functionName === 'nonces') return Promise.resolve(BigInt(0));
        if (functionName === 'ownerOf') return Promise.reject(ownerAbsentError());
        return Promise.reject(new Error('unexpected contract read'));
      },
    );
  };

  beforeEach(() => {
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: false,
      error: undefined,
    };
    mockWaitParameters = {};
    mockPublicClientOptions = undefined;
    mockRefetchReceipt.mockClear();
    mockGetTransactionReceipt.mockReset();
    mockGetTransaction.mockReset();
    mockGetBlock.mockReset();
    mockGetBlock.mockRejectedValue(new Error('safe block unavailable'));
    mockReadContract.mockReset();
    mockSignedMint.mockReset();
    mockSignedMintWithChain.mockReset();
    mockVerifyNonce.mockReset();
    mockVerifyNonce.mockResolvedValue(true);
    mockCheckTokenExists.mockReset();
    mockCheckTokenExists.mockResolvedValue(false);
    mockGetFreshAuthStatus.mockReset();
    mockGetFreshAuthStatus.mockResolvedValue({
      state: 'authenticated',
      address: '0xabc0000000000000000000000000000000000000',
    });
    mockInvalidateAuthSessionIfCurrent.mockReset();
    mockInvalidateAuthSessionIfCurrent.mockReturnValue(true);
    mockGetAuthSessionGeneration.mockReset();
    mockGetAuthSessionGeneration.mockReturnValue(0);
    mockAddToast.mockReset();
    mockAccountState = {
      address: '0xabc0000000000000000000000000000000000000',
      isConnected: true,
    };
    window.dataLayer = [];
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never;
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('confirms the original receipt once and pins receipt reads to the deploy chain', async () => {
    const { result, rerender } = await renderSubmittedMint();

    expect(mockPublicClientOptions).toEqual({ chainId: getChainId() });
    expect(mockWaitParameters.chainId).toBe(getChainId());

    mockReceiptState = {
      data: { transactionHash: ORIGINAL_HASH, status: 'success' },
      isSuccess: true,
      isLoading: false,
      isError: false,
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionConfirmation).toEqual({
        originalHash: ORIGINAL_HASH,
        transactionHash: ORIGINAL_HASH,
      }),
    );
    expect(result.current.txConfirmed).toBe(true);
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
  });

  it('never treats a raw reverted receipt as success even if the query reports isSuccess', async () => {
    const { result, rerender } = await renderSubmittedMint();

    mockReceiptState = {
      data: { transactionHash: ORIGINAL_HASH, status: 'reverted' },
      isSuccess: true,
      isLoading: false,
      isError: false,
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({
        originalHash: ORIGINAL_HASH,
        transactionHash: ORIGINAL_HASH,
        kind: 'reverted',
      }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
  });

  it('treats a successful repricing as the same mint and reports the replacement hash', async () => {
    const { result } = await renderSubmittedMint();

    await act(async () => {
      mockWaitParameters.onReplaced?.(replacement('repriced', 'success'));
    });

    expect(result.current.transactionConfirmation).toEqual({
      originalHash: ORIGINAL_HASH,
      transactionHash: REPLACEMENT_HASH,
    });
    expect(result.current.transactionFailure).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
  });

  it('treats a reverted repricing as a definitive failure and unlocks', async () => {
    const { result } = await renderSubmittedMint();

    await act(async () => {
      mockWaitParameters.onReplaced?.(replacement('repriced', 'reverted'));
    });

    expect(result.current.transactionFailure).toMatchObject({
      originalHash: ORIGINAL_HASH,
      transactionHash: REPLACEMENT_HASH,
      kind: 'reverted',
    });
    expect(result.current.txConfirmed).toBe(false);
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
  });

  it.each([
    ['cancelled', 'success', 'cancelled'],
    ['cancelled', 'reverted', 'cancelled'],
    ['replaced', 'success', 'replaced'],
  ] as const)(
    'never reports a %s replacement receipt (%s) as mint success',
    async (reason, status, expectedKind) => {
      const { result, rerender } = await renderSubmittedMint();

      await act(async () => {
        mockWaitParameters.onReplaced?.(replacement(reason, status));
      });
      // viem resolves these receipts; a late raw success must remain ignored.
      mockReceiptState = {
        data: { transactionHash: REPLACEMENT_HASH, status },
        isSuccess: true,
        isLoading: false,
        isError: false,
      };
      rerender();

      expect(result.current.transactionFailure).toMatchObject({ kind: expectedKind });
      expect(result.current.transactionConfirmation).toBeNull();
      expect(result.current.txConfirmed).toBe(false);
      expect(result.current.isBusy).toBe(false);
    },
  );

  it('classifies a mined original revert by direct receipt and unlocks without success', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockGetTransactionReceipt.mockResolvedValueOnce({
      transactionHash: ORIGINAL_HASH,
      status: 'reverted',
    });
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('receipt query failed'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({
        originalHash: ORIGINAL_HASH,
        kind: 'reverted',
      }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
  });

  it('keeps the lock and requires a status check when receipt and transaction are not found', async () => {
    const { result, rerender } = await renderSubmittedMint();
    // Contract boundary is strict `block.timestamp > deadline`; equality is
    // still potentially executable and must remain locked.
    mockUnchangedContractSnapshot(BigInt('9999999999'));
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionStatusUnknown).toMatchObject({
        hash: ORIGINAL_HASH,
        reason: 'not_found',
      }),
    );
    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    expect(result.current.isBusy).toBe(true);
    expect(result.current.loadingStage).toBe('confirming');
    expect(mockRefetchReceipt).toHaveBeenCalledTimes(1);
    expect(mockGetBlock).toHaveBeenCalledWith({ blockTag: 'safe' });
    expect(
      mockReadContract.mock.calls.every(
        ([parameters]) => (parameters as { blockNumber?: bigint }).blockNumber === BigInt(123),
      ),
    ).toBe(true);
    const nonceRead = mockReadContract.mock.calls.find(
      ([parameters]) => (parameters as { functionName?: string }).functionName === 'nonces',
    )?.[0] as { args: [string] };
    const ownerRead = mockReadContract.mock.calls.find(
      ([parameters]) => (parameters as { functionName?: string }).functionName === 'ownerOf',
    )?.[0] as { args: [bigint] };
    expect(nonceRead.args[0]).toBe('0xabc0000000000000000000000000000000000000');
    // Exact server-scaled 35_000_000 / 139_000_000 values, encoded by the
    // contract formula (not a later live GPS position).
    expect(ownerRead.args[0]).toBe(BigInt('350000000139000000'));

    let duplicateAttempt: unknown;
    await act(async () => {
      duplicateAttempt = await result.current.handleMint({
        latitude: 35,
        longitude: 139,
        text: 'duplicate',
      });
    });
    expect(duplicateAttempt).toMatchObject({
      success: false,
      error: 'Transaction already pending',
    });
    expect(mockSignedMint).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.recheckTransactionStatus();
    });
    expect(mockRefetchReceipt).toHaveBeenCalledTimes(2);
  });

  it('unlocks without success when the safe chain timestamp is past the signature deadline', async () => {
    const trackSpy = jest.spyOn(tracker, 'track');
    const { result, rerender } = await renderSubmittedMint();
    mockUnchangedContractSnapshot(BigInt('10000000000'));
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({
        originalHash: ORIGINAL_HASH,
        kind: 'expired',
      }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith(
      'mint_error',
      expect.objectContaining({ error_type: 'TIMEOUT' }),
    );
    trackSpy.mockRestore();
  });

  it('keeps an expired authorization inconclusive when safe contract facts are unavailable', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockGetBlock.mockResolvedValue({
      number: BigInt(124),
      timestamp: BigInt('10000000000'),
    });
    mockReadContract.mockRejectedValue(new Error('state RPC unavailable'));
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionStatusUnknown).toMatchObject({
        hash: ORIGINAL_HASH,
        reason: 'not_found',
      }),
    );
    expect(result.current.transactionFailure).toBeNull();
    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    expect(result.current.isBusy).toBe(true);
  });

  it('performs one read-only safe-chain reconciliation just after the signed deadline', async () => {
    jest.useFakeTimers();
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(9_999_999_998_000);
    mockUnchangedContractSnapshot(BigInt('10000000000'));
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));

    const { result } = await renderSubmittedMint();

    await act(async () => {
      // deadline - now (1s) + the hook's 5s safe-block propagation buffer
      jest.advanceTimersByTime(6000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.transactionFailure).toMatchObject({
      originalHash: ORIGINAL_HASH,
      kind: 'expired',
    });
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.isBusy).toBe(false);
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    dateSpy.mockRestore();
  });

  it('uses terminal safe-chain proof even when the original transaction is still queryable', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockUnchangedContractSnapshot(BigInt('10000000000'));
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockResolvedValue({ hash: ORIGINAL_HASH });
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({
        originalHash: ORIGINAL_HASH,
        kind: 'expired',
      }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
  });

  it('unlocks without success when the signed recipient nonce has advanced', async () => {
    const trackSpy = jest.spyOn(tracker, 'track');
    const { result, rerender } = await renderSubmittedMint();
    mockGetBlock.mockResolvedValue({
      number: BigInt(456),
      timestamp: BigInt('9999999000'),
    });
    mockReadContract.mockImplementation(({ functionName }: { functionName: string }) => {
      if (functionName === 'nonces') return Promise.resolve(BigInt(1));
      if (functionName === 'ownerOf') return Promise.reject(ownerAbsentError());
      return Promise.reject(new Error('unexpected contract read'));
    });
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({
        originalHash: ORIGINAL_HASH,
        kind: 'superseded',
      }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.pendingTxHash).toBeNull();
    expect(result.current.isBusy).toBe(false);
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith(
      'mint_error',
      expect.objectContaining({ error_type: 'UNKNOWN_ERROR' }),
    );
    trackSpy.mockRestore();
  });

  it('uses token existence as terminal proof even when the nonce read fails', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockGetBlock.mockResolvedValue({
      number: BigInt(789),
      timestamp: BigInt('9999999000'),
    });
    mockReadContract.mockImplementation(({ functionName }: { functionName: string }) => {
      if (functionName === 'nonces') return Promise.reject(new Error('nonce RPC failed'));
      if (functionName === 'ownerOf') {
        return Promise.resolve('0xabc0000000000000000000000000000000000000');
      }
      return Promise.reject(new Error('unexpected contract read'));
    });
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionFailure).toMatchObject({ kind: 'superseded' }),
    );
    expect(result.current.transactionConfirmation).toBeNull();
    expect(result.current.isBusy).toBe(false);
  });

  it('does not treat an ownerOf transport error as proof that the token is absent', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockGetBlock.mockResolvedValue({
      number: BigInt(790),
      timestamp: BigInt('9999999000'),
    });
    mockReadContract.mockImplementation(({ functionName }: { functionName: string }) => {
      if (functionName === 'nonces') return Promise.resolve(BigInt(0));
      if (functionName === 'ownerOf') return Promise.reject(new Error('owner RPC failed'));
      return Promise.reject(new Error('unexpected contract read'));
    });
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockRejectedValue(new TransactionNotFoundError({ hash: ORIGINAL_HASH }));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionStatusUnknown).toMatchObject({
        hash: ORIGINAL_HASH,
        reason: 'not_found',
      }),
    );
    expect(result.current.transactionFailure).toBeNull();
    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    expect(result.current.isBusy).toBe(true);
  });

  it('keeps the lock and records rpc_error for transport failures', async () => {
    const { result, rerender } = await renderSubmittedMint();
    mockGetTransactionReceipt.mockRejectedValue(new Error('transport unavailable'));
    mockGetTransaction.mockRejectedValue(new Error('transport unavailable'));
    mockReceiptState = {
      data: undefined,
      isSuccess: false,
      isLoading: false,
      isError: true,
      error: new Error('watch stopped'),
    };
    rerender();

    await waitFor(() =>
      expect(result.current.transactionStatusUnknown).toMatchObject({
        hash: ORIGINAL_HASH,
        reason: 'rpc_error',
      }),
    );
    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    expect(result.current.isBusy).toBe(true);
  });

  it('does not unlock after the 30-second probe when a receipt read fails but tx is known', async () => {
    jest.useFakeTimers();
    const { result } = await renderSubmittedMint();
    mockGetTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: ORIGINAL_HASH }),
    );
    mockGetTransaction.mockResolvedValue({ hash: ORIGINAL_HASH });

    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.pendingTxHash).toBe(ORIGINAL_HASH);
    expect(result.current.isBusy).toBe(true);
    expect(result.current.transactionStatusUnknown).toBeNull();
  });

  it('ignores duplicate and stale replacement callbacks', async () => {
    const first = await renderSubmittedMint();
    await act(async () => {
      mockWaitParameters.onReplaced?.(replacement('cancelled', 'success'));
      mockWaitParameters.onReplaced?.(replacement('cancelled', 'success'));
    });
    expect(mockAddToast).toHaveBeenCalledTimes(1);
    first.unmount();

    const SECOND_HASH = `0x${'3'.repeat(64)}` as `0x${string}`;
    const second = await renderSubmittedMint(SECOND_HASH);
    await act(async () => {
      mockWaitParameters.onReplaced?.(replacement('cancelled', 'success'));
    });
    expect(second.result.current.pendingTxHash).toBe(SECOND_HASH);
    expect(second.result.current.transactionFailure).toBeNull();
  });
});
