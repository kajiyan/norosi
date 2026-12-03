/**
 * PR1B-2 — MintingError classification behavior through useMintingLogic.
 *
 * Pins the retry semantics the classifier controls, for BOTH mint types
 * (basic → NewMintModal, chain → ChainMintModal):
 *   - TREE_FULL / SIGNATURE_MALFORMED are terminal: exactly ONE wallet write,
 *     exactly ONE /api/signature fetch (no nonce-retry, no RPC retry);
 *   - ExpiredSignature (SIGNATURE_INVALID) remains nonce-recoverable: the
 *     fresh-signature retry loop still runs (control case).
 */
import type { ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type ReplacementReturnType,
} from 'viem';
import { clientMessages } from '@/i18n/messages';
import errorsEn from '@/i18n/messages/en/Errors.json';
import { tracker } from '@/lib/analytics';
import { TRANSACTION_FAILURE_ANALYTICS_MESSAGES, useMintingLogic } from '../useMintingLogic';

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
const mockPublicClient = {
  getTransactionReceipt: jest.fn(),
  getTransaction: jest.fn(),
  getBlock: jest.fn(),
  readContract: jest.fn(),
  getBlockNumber: jest.fn().mockResolvedValue(BigInt(100)),
  getLogs: jest.fn().mockResolvedValue([]),
  getTransactionCount: jest.fn(),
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
    reset: jest.fn(),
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

function decodedRevert(functionName: string, errorName: string): ContractFunctionExecutionError {
  const revert = new ContractFunctionRevertedError({ abi: [], functionName });
  (revert as unknown as { data: { errorName: string; args: readonly unknown[] } }).data = {
    errorName,
    args: [],
  };
  return new ContractFunctionExecutionError(revert, { abi: [], functionName });
}

describe('useMintingLogic — PR1B-2 classification behavior', () => {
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
    mockSignedMint.mockReset();
    mockSignedMintWithChain.mockReset();
    mockVerifyNonce.mockReset();
    mockVerifyNonce.mockResolvedValue(true);
    mockCheckTokenExists.mockReset();
    mockCheckTokenExists.mockResolvedValue(false);
    mockGetFreshAuthStatus.mockReset();
    mockGetFreshAuthStatus.mockResolvedValue({ state: 'authenticated', address: RECIPIENT });
    mockAddToast.mockReset();
    mockAccountState = { address: RECIPIENT, isConnected: true };
    window.dataLayer = [];
    localStorage.clear();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('TREE_FULL (basic): terminal — one wallet write, one signature fetch, tree message', async () => {
    mockSignedMint.mockRejectedValue(decodedRevert('signedMint', 'TooManyTokensInTree'));

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'TREE_FULL' });
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockAddToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('different parent'),
      }),
    );
  });

  it('TREE_FULL (chain): terminal for signedMintWithChain too', async () => {
    mockSignedMintWithChain.mockRejectedValue(
      decodedRevert('signedMintWithChain', 'TooManyTokensInTree'),
    );

    const { result } = renderHook(() => useMintingLogic({ type: 'chain' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({
        latitude: 35,
        longitude: 139,
        text: 'hi',
        refTokenId: '350000000139000000',
      });
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'TREE_FULL' });
    expect(mockSignedMintWithChain).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('SIGNATURE_MALFORMED (basic): deterministic — no fresh-signature auto-retry', async () => {
    mockSignedMint.mockRejectedValue(decodedRevert('signedMint', 'ECDSAInvalidSignatureLength'));

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'SIGNATURE_MALFORMED' });
    // The old substring match ('ECDSAInvalidSignature' prefix) put this into
    // the nonce-retry loop, burning /api/signature quota on a failure a fresh
    // signature cannot fix. Exactly one fetch and one write now.
    expect(mockSignedMint).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('PR1B-2b: retains the signature 401 body requestId as a server-body incident', async () => {
    const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: async () => ({ requestId: REQUEST_ID }),
    }) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({
      success: false,
      errorCode: 'AUTH_REQUIRED',
      incident: { source: 'server-body', id: REQUEST_ID },
    });
  });

  it('PR1B-2b: prefers the X-Request-Id header and mints a client incident when nothing usable exists', async () => {
    const HEADER_ID = '44444444-4444-4444-8444-444444444444';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: (name: string) => (name === 'x-request-id' ? HEADER_ID : null) },
      json: async () => ({ message: 'boom' }),
    }) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });
    expect(outcome).toMatchObject({
      success: false,
      errorCode: 'API_ERROR',
      incident: { source: 'server-header', id: HEADER_ID },
    });

    // No usable server ID → client-minted, clearly labeled as such.
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: () => null },
      json: async () => ({ message: 'boom' }),
    }) as never;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });
    expect(outcome!.incident?.source).toBe('client');
    expect(outcome!.incident?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('PR1B-2b: a stalled 401 body stream cannot block AUTH_REQUIRED classification (bounded read)', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 401,
        headers: { get: () => null },
        json: () => new Promise(() => {}), // body stream never completes
      }) as never;

      const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
      let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
      await act(async () => {
        const pending = result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
        await jest.advanceTimersByTimeAsync(2_000); // bounded diagnostic read
        outcome = await pending;
      });

      expect(outcome).toMatchObject({ success: false, errorCode: 'AUTH_REQUIRED' });
      expect(outcome!.incident?.source).toBe('client');
    } finally {
      jest.useRealTimers();
    }
  });

  it('PR1B-2b: a response-less fetch failure yields NETWORK_ERROR with a client incident', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'NETWORK_ERROR' });
    expect(outcome!.incident?.source).toBe('client');
  });

  it('PR1B-2b: the fetch wrapper passes AbortError through untouched (no NETWORK_ERROR, no incident)', async () => {
    // Real cancellations settle via the isStillValid/cancelIfStale fence
    // (covered by the staleContext suite); the wrapper's contract is only
    // that it never converts an abort into a network incident.
    global.fetch = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint(
        { latitude: 35, longitude: 139, text: 'hi' },
        undefined,
        // The caller invalidates its context when it aborts — mirror that.
        () => false,
      );
    });

    expect(outcome).toMatchObject({ success: false, cancelled: true });
    expect(outcome!.errorCode).not.toBe('NETWORK_ERROR');
    expect(outcome!.incident).toBeUndefined();
  });

  it('PR1B-2b: a 2xx with an unreadable body still carries an incident from the headers', async () => {
    const HEADER_ID = '99999999-9999-4999-8999-999999999999';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name === 'x-request-id' ? HEADER_ID : null) },
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    }) as never;

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({
      success: false,
      errorCode: 'API_ERROR',
      incident: { source: 'server-header', id: HEADER_ID },
    });
  });

  it('PR1B-2b: a schema-invalid 2xx keeps the server requestId from the raw body', async () => {
    const REQUEST_ID = '88888888-8888-4888-8888-888888888888';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ requestId: REQUEST_ID, broken: true }),
    }) as never;
    // Force the Zod boundary to reject this response.
    const apiSchemas = jest.requireMock('@/lib/validation/apiSchemas') as {
      parseSignatureResponse: jest.Mock | (() => unknown);
    };
    const original = apiSchemas.parseSignatureResponse;
    apiSchemas.parseSignatureResponse = jest.fn(() => ({
      success: false,
      error: { issues: [{ path: ['signature'], message: 'Required' }] },
    }));
    try {
      const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
      let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
      await act(async () => {
        outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      });

      expect(outcome).toMatchObject({
        success: false,
        errorCode: 'VALIDATION_ERROR',
        incident: { source: 'server-body', id: REQUEST_ID },
      });
    } finally {
      apiSchemas.parseSignatureResponse = original;
    }
  });

  it('control — ExpiredSignature stays nonce-recoverable and drives the fresh-signature retry loop', async () => {
    mockSignedMint.mockRejectedValue(decodedRevert('signedMint', 'ExpiredSignature'));

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
    await act(async () => {
      outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
    });

    expect(outcome).toMatchObject({ success: false, errorCode: 'SIGNATURE_INVALID' });
    // Initial attempt + MAX_RETRIES (2) fresh-signature attempts.
    expect(mockSignedMint).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  describe('in Japanese (#50 PR9)', () => {
    const jaMessages = clientMessages('ja');
    const ja = ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale="ja" messages={jaMessages}>
        {children}
      </NextIntlClientProvider>
    );

    const mintInJapanese = async () => {
      const { result } = renderHook(() => useMintingLogic({ type: 'basic' }), { wrapper: ja });
      let outcome: Awaited<ReturnType<typeof result.current.handleMint>>;
      await act(async () => {
        outcome = await result.current.handleMint({ latitude: 35, longitude: 139, text: 'hi' });
      });
      return outcome;
    };

    it('shows the code’s sentence in the toast and the dialog copy; analytics stays English', async () => {
      const trackSpy = jest.spyOn(tracker, 'track');
      mockSignedMint.mockRejectedValue(decodedRevert('signedMint', 'TooManyTokensInTree'));

      const outcome = await mintInJapanese();

      const copy =
        'このつながりは、NFTの数が上限に達しています。ほかのつながりのNFTからリレーしてください。';
      expect(outcome).toMatchObject({ success: false, errorCode: 'TREE_FULL', error: copy });
      expect(mockAddToast).toHaveBeenCalledWith({ type: 'error', message: copy });
      expect(trackSpy).toHaveBeenCalledWith(
        'mint_error',
        expect.objectContaining({
          error_type: 'TREE_FULL',
          error_message: expect.stringContaining('different parent'),
        }),
      );
      trackSpy.mockRestore();
    });

    it('falls back to the generic sentence for an unclassified wallet error, without its raw text', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSignedMint.mockRejectedValue(new Error('provider said something odd'));

      const outcome = await mintInJapanese();

      expect(outcome).toMatchObject({
        success: false,
        errorCode: 'UNKNOWN_ERROR',
        error: 'エラーが起きました。もう一度お試しください。',
      });
      expect(JSON.stringify(mockAddToast.mock.calls)).not.toContain('provider said');
      jest.mocked(console.error).mockRestore();
    });
  });
});

// #50 PR9: analytics keeps these English sentences; the UI shows Errors.transaction.<kind>.
describe('TRANSACTION_FAILURE_ANALYTICS_MESSAGES', () => {
  it.each(Object.entries(TRANSACTION_FAILURE_ANALYTICS_MESSAGES))(
    'en Errors.transaction.%s is the analytics sentence',
    (kind, message) => {
      expect(errorsEn.transaction[kind as keyof typeof errorsEn.transaction]).toBe(message);
    },
  );
});
