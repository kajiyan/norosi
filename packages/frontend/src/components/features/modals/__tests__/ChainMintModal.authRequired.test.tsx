/**
 * ChainMintModal × AUTH_REQUIRED re-auth flow (PR1B-AUTH slice A).
 *
 * Mirror of NewMintModal.authRequired.test.tsx for the relay (chain) modal — the
 * plan requires BOTH modals to verify "re-auth → explicit re-execute → success"
 * and "re-auth cancel", with no auto-resubmit and no double submission. The
 * reconnect wiring (handleReauth + the submitAttemptRef/submitEpochRef fences) is
 * identical to NewMintModal; this pins that Chain behaves the same.
 *
 * FAITHFUL form stub (see NewMintModal.authRequired): the message is driven through
 * the parent `text` state, prepareSubmit() resolves the committed `text`, and the
 * draft flag is reset when the form UNMOUNTS (real Genkouyoushi coordinator). The
 * explicit re-submit test uses a DEFERRED second result and asserts a
 * success-specific observable (submit_latency) plus message retention.
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { tracker } from '@/lib/analytics';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

/* eslint-disable no-var */
var mockReduxState: {
  gps: { latitude: number; longitude: number } | null;
  selectedTokenId: string | null;
  selectedToken: {
    id: string;
    tokenId: string;
    numericColorIndex: number;
    numericGeneration: number;
    treeId?: string;
    refCount: string;
  } | null;
};
var mockDispatch: jest.Mock;
var mockAuthRetryIssue: RetryableHttpClientFailure | undefined;
/* eslint-enable no-var */

jest.mock('react-redux', () => ({
  useSelector: (sel: (s: unknown) => unknown) => sel(mockReduxState),
}));
jest.mock('@/lib/hooks', () => ({ useAppDispatch: () => mockDispatch }));
jest.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({ query: jest.fn().mockResolvedValue({ data: { trees: [] } }) }),
}));
jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (s: { gps: unknown }) => s.gps,
  selectLocationFetchStatus: () => 'succeeded',
  fetchCurrentLocation: () => ({ type: 'sensor/fetch' }),
  requestMapCenter: () => ({ type: 'sensor/center' }),
}));
jest.mock('@/lib/slices/nftMapSlice', () => ({
  selectSelectedTokenId: (s: { selectedTokenId: unknown }) => s.selectedTokenId,
  selectProcessedSelectedToken: (s: { selectedToken: unknown }) => s.selectedToken,
  selectSessionCutoffStatus: () => 'ready',
  insertMintedTokenForSession: (t: unknown) => ({ type: 'nft/insert', payload: t }),
}));
jest.mock('@/lib/analytics', () => ({ tracker: { track: jest.fn() } }));
jest.mock('@/utils', () => ({
  calculateH3Indices: () => ({ h3r6: '', h3r8: '', h3r10: '', h3r12: '' }),
  tokenIdToGraphBytesHex: () => '0x0',
}));
jest.mock('@/hooks/useNorosi', () => ({ calculateTokenId: () => BigInt(1) }));
jest.mock('@/hooks/useMapPreCapture', () => ({
  ...jest.requireActual('@/hooks/useMapPreCapture'),
  useMapPreCapture: () => ({
    mapDataUrl: null,
    capturePosition: null,
    isCapturing: false,
    handleCaptured: jest.fn(),
    handleError: jest.fn(),
  }),
}));

const executeMintMock = jest.fn();
const authenticateMock = jest.fn();
const cancelAuthenticationMock = jest.fn();
/* eslint-disable no-var */
var mockIsAuthenticated = true;
var mockIsAuthenticating = false;
/* eslint-enable no-var */
jest.mock('@/hooks', () => ({
  useMintingLogic: () => ({
    handleMint: executeMintMock,
    loadingStage: 'idle',
    txConfirmed: false,
  }),
  useSiweAuth: () => ({
    isAuthenticated: mockIsAuthenticated,
    isAuthenticating: mockIsAuthenticating,
    authenticate: authenticateMock,
    cancelAuthentication: cancelAuthenticationMock,
    retryIssue: mockAuthRetryIssue,
  }),
  useEffectiveWeatherColorIndex: () => 5,
}));
jest.mock('@/hooks/useTargetChainSwitch', () => ({
  useTargetChainSwitch: () => ({ onSwitchNetwork: jest.fn(), isSwitching: false }),
}));
jest.mock('@/components/features/mint-animation/RasterMapCapture', () => ({
  RasterMapCapture: () => null,
}));
jest.mock('@/components/features/MintSuccessDialog', () => ({ MintSuccessDialog: () => null }));

// Capture MintErrorDialog props so the test can trigger re-auth and observe the affordance.
let lastErrorDialogProps: {
  isOpen: boolean;
  onClose: () => void;
  onReauth?: () => void | Promise<void>;
  onRetry?: () => void | Promise<void>;
  errorMessage: string;
  retryIssue?: RetryableHttpClientFailure;
  title?: string;
  actionLabel?: string;
} | null = null;
jest.mock('@/components/features/MintErrorDialog', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    MintErrorDialog: (props: {
      isOpen: boolean;
      onClose: () => void;
      errorMessage: string;
      onReauth?: () => void | Promise<void>;
      isReauthenticating?: boolean;
      onRetry?: () => void | Promise<void>;
      retryIssue?: RetryableHttpClientFailure;
      title?: string;
      actionLabel?: string;
    }) => {
      lastErrorDialogProps = {
        isOpen: props.isOpen,
        onClose: props.onClose,
        onReauth: props.onReauth,
        onRetry: props.onRetry,
        errorMessage: props.errorMessage,
        retryIssue: props.retryIssue,
        title: props.title,
        actionLabel: props.actionLabel,
      };
      return props.isOpen
        ? ReactActual.createElement('div', {
            'data-testid': 'error-dialog',
            'data-has-reauth': String(typeof props.onReauth === 'function'),
          })
        : null;
    },
  };
});

// RelayMintDialogContent stub — the relay mint FORM. Faithful to the real draft/text
// lifecycle (see NewMintModal.authRequired): typing drives the parent `text`,
// prepareSubmit resolves the committed `text`, and the draft flag is reset on unmount.
jest.mock('@/components/features/RelayMintDialogContent', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const FormBody = (p: {
    text: string;
    canSubmit: boolean;
    isSubmitting: boolean;
    canCancel?: boolean;
    onClose: () => void;
    onSubmit: () => void;
    onTextChange: (t: string) => void;
    onDraftStateChange?: (b: boolean) => void;
  }) => {
    // Genkouyoushi resets the parent draft flag to false on unmount (dialog closed).
    // onDraftStateChange (the parent's setHasDraftText) is a stable state setter.
    const onDraftStateChange = p.onDraftStateChange;
    ReactActual.useEffect(() => () => onDraftStateChange?.(false), [onDraftStateChange]);
    return (
      <div>
        <input
          data-testid="text-input"
          value={p.text}
          onChange={(e) => {
            p.onTextChange(e.target.value);
            p.onDraftStateChange?.(e.target.value.length > 0);
          }}
        />
        <button data-testid="submit" disabled={!p.canSubmit} onClick={p.onSubmit} />
        {/* Same gate as the real Cancel button: usable while submitting only with canCancel. */}
        <button
          data-testid="cancel"
          disabled={p.isSubmitting && !p.canCancel}
          onClick={p.onClose}
        />
      </div>
    );
  };
  return {
    RelayMintDialogContent: (props: {
      isOpen: boolean;
      text: string;
      canSubmit: boolean;
      isSubmitting: boolean;
      canCancel?: boolean;
      onClose: () => void;
      onSubmit: () => void;
      onTextChange: (t: string) => void;
      onDraftStateChange?: (b: boolean) => void;
      genkouyoushiRef?: React.Ref<{ prepareSubmit: () => Promise<string> }>;
    }) => {
      ReactActual.useImperativeHandle(
        props.genkouyoushiRef ?? null,
        () => ({ prepareSubmit: async () => props.text }),
        [props.text],
      );
      if (!props.isOpen) return null;
      return (
        <FormBody
          text={props.text}
          canSubmit={props.canSubmit}
          isSubmitting={props.isSubmitting}
          canCancel={props.canCancel}
          onClose={props.onClose}
          onSubmit={props.onSubmit}
          onTextChange={props.onTextChange}
          onDraftStateChange={props.onDraftStateChange}
        />
      );
    },
  };
});

import ChainMintModal from '../ChainMintModal';

describe('ChainMintModal — AUTH_REQUIRED re-auth flow', () => {
  const trackMock = tracker.track as jest.Mock;

  const typeMessage = (value = '私です') =>
    fireEvent.change(screen.getByTestId('text-input'), { target: { value } });

  beforeEach(() => {
    jest.clearAllMocks();
    lastErrorDialogProps = null;
    mockReduxState = {
      gps: { latitude: 35.6789, longitude: 139.1234 },
      selectedTokenId: '123',
      // treeId omitted (undefined) so fetchTreePrediction returns defaults without Apollo.
      selectedToken: {
        id: 'nft_123',
        tokenId: '123',
        numericColorIndex: 5,
        numericGeneration: 0,
        refCount: '0',
      },
    };
    mockIsAuthenticated = true;
    mockIsAuthenticating = false;
    mockAuthRetryIssue = undefined;
    mockDispatch = jest.fn();
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: getChainId(),
    });
  });

  it('SIWE 署名待ち中の「やめる」は認証を取り消して無音で閉じる（エラーダイアログを出さない）', async () => {
    // authenticate() never settles (the mobile deep link to MetaMask was dropped); like the
    // Provider, the mock flags the pending prompt only once asked.
    mockIsAuthenticated = false;
    authenticateMock.mockImplementation(() => {
      mockIsAuthenticating = true;
      return new Promise<boolean>(() => {});
    });
    const onClose = jest.fn();

    render(<ChainMintModal isOpen onClose={onClose} />);
    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(authenticateMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('cancel')).toBeEnabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('cancel'));
    });

    expect(cancelAuthenticationMock).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('署名待ちでない送信中は「やめる」が無効のまま（認証取消も close も起きない）', async () => {
    mockIsAuthenticated = false;
    authenticateMock.mockReturnValue(new Promise<boolean>(() => {}));
    const onClose = jest.fn();

    render(<ChainMintModal isOpen onClose={onClose} />);
    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(authenticateMock).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('cancel')).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('cancel'));
    });
    expect(cancelAuthenticationMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a re-auth affordance on AUTH_REQUIRED and RESTORES the relay form after successful re-auth', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    authenticateMock.mockResolvedValue(true);

    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('error-dialog')).toHaveAttribute('data-has-reauth', 'true');
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument(); // form hidden

    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });

    expect(authenticateMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('submit')).toBeInTheDocument());
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('after re-auth restores the form, only an EXPLICIT second submit re-invokes the relay mint (no auto-resubmit), retains the message, and succeeds', async () => {
    let resolveSecond!: (v: { success: boolean; hash: `0x${string}` }) => void;
    executeMintMock
      .mockResolvedValueOnce({
        success: false,
        error: 'We could not verify your session. Please reconnect your wallet and try again.',
        errorCode: 'AUTH_REQUIRED',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    authenticateMock.mockResolvedValue(true);

    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage('私です');
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(executeMintMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });
    await waitFor(() => expect(screen.getByTestId('submit')).toBeInTheDocument());
    expect(executeMintMock).toHaveBeenCalledTimes(1); // no silent retry
    expect(authenticateMock).toHaveBeenCalledTimes(1); // single SIWE
    expect(screen.getByTestId('submit')).not.toBeDisabled(); // message retained via `text`
    expect(trackMock).not.toHaveBeenCalledWith('submit_latency', expect.anything());

    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(2));
    // In-flight: form is locked; a stray click cannot double-submit.
    expect(screen.getByTestId('submit')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    expect(executeMintMock).toHaveBeenCalledTimes(2);
    expect(trackMock).not.toHaveBeenCalledWith('submit_latency', expect.anything());

    await act(async () => {
      resolveSecond({ success: true, hash: '0xdeadbeef' });
      await Promise.resolve();
    });

    // Success-specific observable (only the success branch emits submit_latency).
    expect(trackMock).toHaveBeenCalledWith(
      'submit_latency',
      expect.objectContaining({ mint_type: 'relay' }),
    );
    // The retried relay reused the SAME committed message as the first attempt.
    expect(executeMintMock.mock.calls[1][0].text).toBe('私です');
    expect(executeMintMock.mock.calls[1][0].text).toBe(executeMintMock.mock.calls[0][0].text);
    expect(authenticateMock).toHaveBeenCalledTimes(1);
    expect(executeMintMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('submit')).toBeInTheDocument();
  });

  it('does NOT reopen a modal dismissed mid-re-auth, even if auth resolves before the [isOpen] effect', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    let resolveAuth!: (ok: boolean) => void;
    authenticateMock.mockReturnValue(
      new Promise<boolean>((r) => {
        resolveAuth = r;
      }),
    );

    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    act(() => {
      lastErrorDialogProps!.onClose!();
    });
    await act(async () => {
      resolveAuth(true);
      await Promise.resolve();
    });

    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('does NOT reopen the form if the account switches during re-auth (submitEpochRef fence)', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    let resolveAuth!: (ok: boolean) => void;
    authenticateMock.mockReturnValue(
      new Promise<boolean>((r) => {
        resolveAuth = r;
      }),
    );

    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xaaa',
      chainId: getChainId(),
    });
    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    act(() => {
      (useAccount as jest.Mock).mockReturnValue({
        isConnected: true,
        address: '0xbbb',
        chainId: getChainId(),
      });
      rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
    });
    await act(async () => {
      resolveAuth(true);
      await Promise.resolve();
    });

    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
  });

  it('keeps the relay form (and the typed message) on AUTH_UNAVAILABLE — no error dialog, retry via submit', async () => {
    // AUTH_UNAVAILABLE is a transient hold & retry (429/5xx/offline). Unlike a generic
    // failure it must NOT hide the form / open the Mint Failed dialog (which loses the
    // draft on close) — the form and the typed message stay so the user can just retry.
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'Sign-in is temporarily unavailable. Please wait a moment and try again.',
      errorCode: 'AUTH_UNAVAILABLE',
    });

    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage('私です');
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // No error dialog; the form and its committed message survive.
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('submit')).toBeInTheDocument();
    expect(screen.getByTestId('text-input')).toHaveValue('私です');

    // An explicit retry re-invokes the relay mint (the recovered path).
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('returns from a relay retry gate without network work and preserves draft and parent', async () => {
    const retryIssue: RetryableHttpClientFailure = {
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Mint authorization is temporarily unavailable.',
      incident: { source: 'client', id: '11111111-1111-4111-8111-111111111111' },
      requiresManualRetry: true,
      retry: { afterSeconds: 1, retryAtClientMs: 0, displayAtMs: 0 },
    };
    executeMintMock.mockResolvedValue({
      success: false,
      error: retryIssue.message,
      errorCode: 'API_ERROR',
      retryIssue,
    });

    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      typeMessage('保持する下書き');
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    expect(lastErrorDialogProps).toMatchObject({
      retryIssue,
      title: 'Mint temporarily unavailable',
      actionLabel: 'Back to mint',
    });
    expect(executeMintMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await lastErrorDialogProps!.onRetry!();
    });
    expect(executeMintMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('text-input')).toHaveValue('保持する下書き');

    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    expect(executeMintMock).toHaveBeenCalledTimes(2);
    expect(executeMintMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: '保持する下書き', refTokenId: '123' }),
      expect.anything(),
      expect.any(Function),
    );
  });

  it('keeps the error dialog and does not auto-resubmit when re-auth fails', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    authenticateMock.mockResolvedValue(false); // re-auth fails

    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    const submitCallsBefore = executeMintMock.mock.calls.length;
    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });

    expect(screen.getByTestId('error-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
    expect(executeMintMock.mock.calls.length).toBe(submitCallsBefore);
  });

  it('keeps the relay re-auth action when live rate-limit metadata is consumed', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let nowMs = 1_000;
    nowSpy.mockImplementation(() => nowMs);
    mockIsAuthenticated = false;
    mockAuthRetryIssue = {
      status: 429,
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Authentication is temporarily unavailable.',
      incident: { source: 'server-header', id: '22222222-2222-4222-8222-222222222222' },
      requiresManualRetry: true,
      retry: { afterSeconds: 5, retryAtClientMs: 6_000, displayAtMs: 6_000 },
    };

    let resolveRetry!: (ok: boolean) => void;
    authenticateMock.mockResolvedValueOnce(false).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRetry = resolve;
        }),
    );
    const onClose = jest.fn();
    const { rerender } = render(<ChainMintModal isOpen onClose={onClose} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(lastErrorDialogProps).toMatchObject({
      retryIssue: mockAuthRetryIssue,
      title: 'Authentication temporarily unavailable',
      actionLabel: 'Retry authentication',
      // PR1B-2b regression: the gate's precise message stays primary when the
      // failure carries no incident of its own.
      errorMessage: 'Authentication is temporarily unavailable.',
    });
    expect(authenticateMock).toHaveBeenCalledTimes(1);
    expect(executeMintMock).not.toHaveBeenCalled();

    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });
    expect(authenticateMock).toHaveBeenCalledTimes(1);

    nowMs = 6_000;
    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    expect(authenticateMock).toHaveBeenCalledTimes(2);

    mockAuthRetryIssue = undefined;
    rerender(<ChainMintModal isOpen onClose={onClose} />);
    expect(lastErrorDialogProps?.onReauth).toEqual(expect.any(Function));

    await act(async () => {
      resolveRetry(false);
      await Promise.resolve();
    });
    expect(lastErrorDialogProps?.onReauth).toEqual(expect.any(Function));
    expect(executeMintMock).not.toHaveBeenCalled();
    nowSpy.mockRestore();
  });
});
