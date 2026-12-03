/**
 * NewMintModal × AUTH_REQUIRED re-auth flow (PR1B-AUTH slice A).
 *
 * Pins the Codex P1: after a successful re-authentication the mint FORM must be
 * restored. The form is gated on `showMintDialog` (which the error branch set to
 * false), and the `[isOpen]` open-sync effect will NOT re-run because `isOpen` is
 * unchanged — so handleReauth must explicitly re-show the form or the modal goes
 * blank and the user cannot retry.
 *
 * FAITHFUL form stub: the message is driven through the parent `text` state
 * (onTextChange), `prepareSubmit()` resolves the committed `text` (the non-iOS
 * contract), and the draft flag is reset to false when the form UNMOUNTS —
 * mirroring the real Genkouyoushi coordinator (useIOSCompositionCoordinator unmount
 * effect). So retention across the error→re-auth cycle comes from `text` (which no
 * re-auth path resets), NOT from a sticky draft mock. MintErrorDialog is stubbed to
 * capture its props so the test can trigger onReauth and observe the affordance.
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { tracker } from '@/lib/analytics';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

/* eslint-disable no-var */
var mockReduxState: { gps: { latitude: number; longitude: number } | null };
var mockDispatch: jest.Mock;
var mockAuthRetryIssue: RetryableHttpClientFailure | undefined;
/* eslint-enable no-var */

jest.mock('react-redux', () => ({
  useSelector: (sel: (s: unknown) => unknown) => sel(mockReduxState),
}));
jest.mock('@/lib/hooks', () => ({ useAppDispatch: () => mockDispatch }));
jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (s: { gps: unknown }) => s.gps,
  selectLocationFetchStatus: () => 'succeeded',
  fetchCurrentLocation: () => ({ type: 'sensor/fetch' }),
  requestMapCenter: () => ({ type: 'sensor/center' }),
}));
jest.mock('@/lib/slices/nftMapSlice', () => ({
  insertMintedTokenForSession: (t: unknown) => ({ type: 'nft/insert', payload: t }),
  selectSessionCutoffStatus: () => 'ready',
}));
jest.mock('@/lib/slices/signalSlice', () => ({
  insertSignal: (s: unknown) => ({ type: 'signal/insert', payload: s }),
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
  incident?: { source: string; id: string } | null;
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
      incident?: { source: string; id: string } | null;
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
        incident: props.incident,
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

// MintDialogContent stub — the mint FORM. Faithful to the real draft/text lifecycle:
// - typing drives the parent `text` (onTextChange) and marks a draft (onDraftStateChange).
// - prepareSubmit() resolves the current committed `text` (non-iOS contract).
// - the inner form body UNMOUNTS when the dialog hides, and its cleanup resets the
//   draft flag to false — exactly like the real Genkouyoushi coordinator. So a form
//   restored after re-auth is submittable only because `text` persisted, not draft.
jest.mock('@/components/features/MintDialogContent', () => {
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
    // onDraftStateChange (the parent's setHasDraftText) is a stable state setter, so
    // this effect runs once and its cleanup fires only on unmount.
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
    MintDialogContent: (props: {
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
jest.mock('@/components/features/RelayMintDialogContent', () => ({
  RelayMintDialogContent: () => null,
}));

import NewMintModal from '../NewMintModal';

describe('NewMintModal — AUTH_REQUIRED re-auth flow', () => {
  const trackMock = tracker.track as jest.Mock;

  const typeMessage = (value = '私です') =>
    fireEvent.change(screen.getByTestId('text-input'), { target: { value } });

  beforeEach(() => {
    jest.clearAllMocks();
    lastErrorDialogProps = null;
    mockReduxState = { gps: { latitude: 35.6789, longitude: 139.1234 } };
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

  it('shows a re-auth affordance on AUTH_REQUIRED and RESTORES the mint form after successful re-auth', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    authenticateMock.mockResolvedValue(true);

    render(<NewMintModal isOpen onClose={jest.fn()} />);

    // Submit → executeMint returns AUTH_REQUIRED → error dialog opens (with re-auth), form hides.
    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('error-dialog')).toHaveAttribute('data-has-reauth', 'true');
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument(); // form hidden

    // Re-auth (captured onReauth) succeeds → the mint form is restored, error dialog gone.
    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });

    expect(authenticateMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('submit')).toBeInTheDocument()); // Codex P1
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('SIWE 署名待ち中の「やめる」は認証を取り消して無音で閉じる（エラーダイアログを出さない）', async () => {
    // Unauthenticated submit → authenticate() never settles (the mobile deep link to MetaMask
    // was dropped). Like the Provider, the mock flags the pending prompt only once asked.
    mockIsAuthenticated = false;
    authenticateMock.mockImplementation(() => {
      mockIsAuthenticating = true;
      return new Promise<boolean>(() => {});
    });
    const onClose = jest.fn();

    render(<NewMintModal isOpen onClose={onClose} />);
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
    // authenticate() pending but the Provider has NOT flagged a prompt (e.g. still fetching
    // the nonce): the submit lock must hold exactly as before.
    mockIsAuthenticated = false;
    authenticateMock.mockReturnValue(new Promise<boolean>(() => {}));
    const onClose = jest.fn();

    render(<NewMintModal isOpen onClose={onClose} />);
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

  it('after re-auth restores the form, only an EXPLICIT second submit re-invokes the mint (no auto-resubmit), retains the message, and succeeds', async () => {
    // Completion point the plan requires: re-auth → EXPLICIT re-execute → success.
    // The second result is DEFERRED so the test can observe (a) the in-flight lock and
    // (b) a success-SPECIFIC observable (submit_latency, emitted only by the success
    // branch) after resolution — otherwise "no error dialog / form present" would hold
    // even for a never-resolving or disabled success path (Codex mutation finding).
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

    render(<NewMintModal isOpen onClose={jest.fn()} />);

    // The user types a real message → committed to the parent `text` state.
    act(() => {
      typeMessage('私です');
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(executeMintMock).toHaveBeenCalledTimes(1);

    // Re-auth restores the form but does NOT auto-resubmit.
    await act(async () => {
      await lastErrorDialogProps!.onReauth!();
    });
    await waitFor(() => expect(screen.getByTestId('submit')).toBeInTheDocument());
    expect(executeMintMock).toHaveBeenCalledTimes(1); // no silent retry
    expect(authenticateMock).toHaveBeenCalledTimes(1); // single SIWE
    // Draft was reset on the form's unmount; the button is enabled only because the
    // committed message survived in `text`.
    expect(screen.getByTestId('submit')).not.toBeDisabled();
    expect(trackMock).not.toHaveBeenCalledWith('submit_latency', expect.anything());

    // The user's EXPLICIT second submit reaches the mint (result still in-flight).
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
    // Success handling has NOT run yet (still pending).
    expect(trackMock).not.toHaveBeenCalledWith('submit_latency', expect.anything());

    // Resolve the second mint → the success branch runs.
    await act(async () => {
      resolveSecond({ success: true, hash: '0xdeadbeef' });
      await Promise.resolve();
    });

    // Success-specific observable (only the success branch emits submit_latency).
    expect(trackMock).toHaveBeenCalledWith(
      'submit_latency',
      expect.objectContaining({ mint_type: 'new' }),
    );
    // The retried mint reused the SAME committed message as the first attempt.
    expect(executeMintMock.mock.calls[1][0].text).toBe('私です');
    expect(executeMintMock.mock.calls[1][0].text).toBe(executeMintMock.mock.calls[0][0].text);
    // Exactly one SIWE and two mint calls; no error dialog reopens; form stays (confirming).
    expect(authenticateMock).toHaveBeenCalledTimes(1);
    expect(executeMintMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('submit')).toBeInTheDocument();
  });

  it('does NOT reopen a modal dismissed mid-re-auth, even if auth resolves before the [isOpen] effect (Codex P2)', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    // Deferred auth so the test can dismiss the modal mid-flight.
    let resolveAuth!: (ok: boolean) => void;
    authenticateMock.mockReturnValue(
      new Promise<boolean>((r) => {
        resolveAuth = r;
      }),
    );

    render(<NewMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    // Start re-auth (wallet request pending)…
    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    // …the user dismisses via the error dialog (Close/Escape/backdrop → handleErrorDialogClose)…
    act(() => {
      lastErrorDialogProps!.onClose!();
    });
    // …and re-auth resolves BEFORE the passive [isOpen] effect could bump the attempt ref.
    // The synchronous submitAttemptRef bump in handleErrorDialogClose must invalidate it.
    await act(async () => {
      resolveAuth(true);
      await Promise.resolve();
    });

    // The dismissed modal must stay closed — the form is NOT forced back open.
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('does NOT reopen the form if the account switches during re-auth (uiEpochRef fence)', async () => {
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
    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);

    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    // Start re-auth for account A (pending)…
    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    // …the user switches to account B — the address-dep layout effect advances submitEpochRef…
    act(() => {
      (useAccount as jest.Mock).mockReturnValue({
        isConnected: true,
        address: '0xbbb',
        chainId: getChainId(),
      });
      rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    });
    // …and account A's re-auth resolves afterwards.
    await act(async () => {
      resolveAuth(true);
      await Promise.resolve();
    });

    // A's stale re-auth must NOT reopen the form for account B's context.
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
  });

  it('reopens the form after re-auth even if the relay range moved meanwhile', async () => {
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

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    // Re-auth is pending in the wallet when a weather answer moves the relay range…
    act(() => {
      void lastErrorDialogProps!.onReauth!();
    });
    act(() => {
      rerender(<NewMintModal isOpen onClose={jest.fn()} isParentInRange />);
    });
    await act(async () => {
      resolveAuth(true);
      await Promise.resolve();
    });

    // …the same wallet signed in, so the form comes back (one wallet request only).
    expect(screen.getByTestId('submit')).toBeInTheDocument();
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
    expect(authenticateMock).toHaveBeenCalledTimes(1);
  });
  it('keeps the mint form (and the typed message) on AUTH_UNAVAILABLE — no error dialog, retry via submit', async () => {
    // AUTH_UNAVAILABLE is a transient hold & retry (429/5xx/offline). Unlike a generic
    // failure it must NOT hide the form / open the Mint Failed dialog (which loses the
    // draft on close) — the form and the typed message stay so the user can just retry.
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'Sign-in is temporarily unavailable. Please wait a moment and try again.',
      errorCode: 'AUTH_UNAVAILABLE',
    });

    render(<NewMintModal isOpen onClose={jest.fn()} />);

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

    // An explicit retry re-invokes the mint (the recovered path) with the same message.
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();
  });

  it('returns from a mint retry gate without network work and preserves the draft', async () => {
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

    render(<NewMintModal isOpen onClose={jest.fn()} />);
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
  });

  it('keeps the error dialog and does not auto-resubmit when re-auth fails', async () => {
    executeMintMock.mockResolvedValue({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
    });
    authenticateMock.mockResolvedValue(false); // re-auth fails

    render(<NewMintModal isOpen onClose={jest.fn()} />);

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

    // Failed re-auth: the error dialog stays, the form is not reopened, and there is no
    // silent re-submit (retry is explicit).
    expect(screen.getByTestId('error-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('submit')).not.toBeInTheDocument();
    expect(executeMintMock.mock.calls.length).toBe(submitCallsBefore);
  });

  it('prefers the CURRENT 401 message and incident over stale auth retry-gate metadata', async () => {
    // PR1B-2b regression (maintainer review): a leftover 429 gate on the
    // provider must not override the message of a fresh 401 that carries its
    // own incident. The gate stays visible as the countdown block; the primary
    // description and the "Current mint request" ID belong to the 401.
    const CURRENT_INCIDENT = {
      source: 'server-body' as const,
      id: '22222222-2222-4222-8222-222222222222',
    };
    executeMintMock.mockResolvedValueOnce({
      success: false,
      error: 'We could not verify your session. Please reconnect your wallet and try again.',
      errorCode: 'AUTH_REQUIRED',
      incident: CURRENT_INCIDENT,
    });

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      typeMessage();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());

    // Stale gate surfaces afterwards (e.g. cross-tab reconciliation lag).
    mockIsAuthenticated = false;
    mockAuthRetryIssue = {
      status: 429,
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Authentication is temporarily unavailable.',
      incident: { source: 'server-header', id: '11111111-1111-4111-8111-111111111111' },
      requiresManualRetry: true,
      retry: { afterSeconds: 5, retryAtClientMs: Date.now() + 5_000, displayAtMs: Date.now() },
    };
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    expect(lastErrorDialogProps).toMatchObject({
      // The CURRENT failure's message stays primary (it has its own incident)…
      errorMessage: 'We could not verify your session. Please reconnect your wallet and try again.',
      incident: CURRENT_INCIDENT,
      // …while the gate still decorates the recovery action.
      retryIssue: mockAuthRetryIssue,
    });
  });

  it('keeps the re-auth action when live rate-limit metadata is consumed during retry', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let nowMs = 1_000;
    nowSpy.mockImplementation(() => nowMs);
    mockIsAuthenticated = false;
    mockAuthRetryIssue = {
      status: 429,
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Authentication is temporarily unavailable.',
      incident: { source: 'server-header', id: '11111111-1111-4111-8111-111111111111' },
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
    const { rerender } = render(<NewMintModal isOpen onClose={onClose} />);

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
      // PR1B-2b regression: the gate's precise message (countdown semantics)
      // must stay primary — not the generic "Authentication failed" text —
      // because this failure carries no incident of its own.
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

    // AuthProvider consumes the live gate before nonce/sign/verify settles.
    mockAuthRetryIssue = undefined;
    rerender(<NewMintModal isOpen onClose={onClose} />);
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
