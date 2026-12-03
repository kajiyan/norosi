/**
 * NewMintModal × PR1B-SIGNAL client retry contract.
 *
 * These tests keep the real NewMintModal orchestration and replace only its
 * heavyweight children/hooks. The form still drives the modal's real `text`
 * state and `prepareSubmit()` returns that committed value.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useAccount } from 'wagmi';
import { clientMessages } from '@/i18n/messages';
import { tracker } from '@/lib/analytics';
import type { Signal } from '@/types';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

/* eslint-disable no-var */
var mockReduxState: { gps: { latitude: number; longitude: number } | null };
var mockDispatch: jest.Mock;
var mockLastErrorProps: {
  isOpen: boolean;
  onClose: () => void;
  onRetry?: () => void | Promise<void>;
  isRetrying?: boolean;
  errorMessage: string;
  retryIssue?: RetryableHttpClientFailure;
} | null;
/* eslint-enable no-var */

jest.mock('react-redux', () => ({
  useSelector: (selector: (state: unknown) => unknown) => selector(mockReduxState),
}));
jest.mock('@/lib/hooks', () => ({ useAppDispatch: () => mockDispatch }));
jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (state: { gps: unknown }) => state.gps,
  selectLocationFetchStatus: () => 'succeeded',
  fetchCurrentLocation: () => ({ type: 'sensor/fetch' }),
  requestMapCenter: () => ({ type: 'sensor/center' }),
}));
jest.mock('@/lib/slices/nftMapSlice', () => ({
  insertMintedTokenForSession: (token: unknown) => ({ type: 'nft/insert', payload: token }),
  selectSessionCutoffStatus: () => 'ready',
}));
jest.mock('@/lib/slices/signalSlice', () => ({
  insertSignal: (signal: unknown) => ({ type: 'signal/insert', payload: signal }),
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
jest.mock('@/hooks', () => ({
  useMintingLogic: () => ({
    handleMint: jest.fn(),
    loadingStage: 'idle',
    txConfirmed: false,
  }),
  useSiweAuth: () => ({
    isAuthenticated: true,
    isAuthenticating: false,
    authenticate: jest.fn(),
    cancelAuthentication: jest.fn(),
  }),
}));
jest.mock('@/hooks/useTargetChainSwitch', () => ({
  useTargetChainSwitch: () => ({ onSwitchNetwork: jest.fn(), isSwitching: false }),
}));
jest.mock('@/components/features/mint-animation/RasterMapCapture', () => ({
  RasterMapCapture: () => null,
}));
jest.mock('@/components/features/MintSuccessDialog', () => ({
  MintSuccessDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="success-dialog" /> : null,
}));
jest.mock('@/components/features/MintErrorDialog', () => ({
  MintErrorDialog: (props: {
    isOpen: boolean;
    onClose: () => void;
    onRetry?: () => void | Promise<void>;
    isRetrying?: boolean;
    errorMessage: string;
    retryIssue?: RetryableHttpClientFailure;
  }) => {
    mockLastErrorProps = props;
    if (!props.isOpen) return null;
    return (
      <div data-testid="error-dialog">
        <span>{props.errorMessage}</span>
        {props.onRetry && (
          <button
            data-testid="retry-post"
            disabled={
              props.isRetrying ||
              (props.retryIssue !== undefined &&
                Date.now() < props.retryIssue.retry.retryAtClientMs)
            }
            onClick={() => void props.onRetry?.()}
          >
            Retry post
          </button>
        )}
        <button data-testid="close-error" onClick={props.onClose}>
          Close
        </button>
      </div>
    );
  },
}));

// Faithful lightweight form: the user's edit updates NewMintModal's real `text`
// state, while prepareSubmit returns that committed state.
jest.mock('@/components/features/MintDialogContent', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    MintDialogContent: (props: {
      isOpen: boolean;
      text: string;
      onTextChange: (value: string) => void;
      onDraftStateChange?: (hasDraft: boolean) => void;
      onSubmit: () => void;
      canSubmit: boolean;
      genkouyoushiRef?: React.Ref<{ prepareSubmit: () => Promise<string> }>;
    }) => {
      ReactActual.useImperativeHandle(
        props.genkouyoushiRef ?? null,
        () => ({ prepareSubmit: async () => props.text }),
        [props.text],
      );
      if (!props.isOpen) return null;
      return (
        <div>
          <input
            data-testid="message"
            value={props.text}
            onChange={(event) => {
              props.onTextChange(event.target.value);
              props.onDraftStateChange?.(event.target.value.length > 0);
            }}
          />
          <button data-testid="submit" disabled={!props.canSubmit} onClick={props.onSubmit}>
            Light
          </button>
        </div>
      );
    },
  };
});
jest.mock('@/components/features/RelayMintDialogContent', () => ({
  RelayMintDialogContent: () => null,
}));

import NewMintModal from '../NewMintModal';

const signal: Signal = {
  signalId: 'sig_same_result',
  latitude: 35_678_900,
  longitude: 139_123_400,
  quadrant: 0,
  h3r6: '862e',
  h3r8: '882e',
  h3r10: '8a2e',
  h3r12: '8c2e',
  message: '私です',
  colorIndex: 13,
  rootId: 'sig_same_result',
  rootType: 'signal',
  createdAt: 1_700_000_000,
  expiresAt: 1_700_086_400,
};

const IDEMPOTENCY_KEY = '11111111-1111-4111-8111-111111111111';
const SERVER_INCIDENT_ID = '22222222-2222-4222-8222-222222222222';
const CLIENT_INCIDENT_ID = '33333333-3333-4333-8333-333333333333';
const SECOND_SERVER_INCIDENT_ID = '44444444-4444-4444-8444-444444444444';
const SECOND_IDEMPOTENCY_KEY = '55555555-5555-4555-8555-555555555555';
const RETRY_RECEIVED_AT = Date.parse('2026-07-26T15:00:00.000Z');

const response = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response => {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
    json: jest.fn().mockResolvedValue(body),
    text: jest.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
};

const signalInsertCalls = () =>
  mockDispatch.mock.calls
    .map(([action]) => action)
    .filter((action) => action?.type === 'signal/insert');

const submitLight = async () => {
  fireEvent.change(screen.getByTestId('message'), { target: { value: '私です' } });
  expect(screen.getByTestId('submit')).toBeEnabled();
  await act(async () => {
    fireEvent.click(screen.getByTestId('submit'));
  });
};

const originalFetch = global.fetch;
const originalRandomUUID = globalThis.crypto.randomUUID;
const fetchMock = jest.fn();
const randomUUIDMock = jest.fn();

beforeAll(() => {
  global.fetch = fetchMock as typeof fetch;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: randomUUIDMock,
  });
});

afterAll(() => {
  global.fetch = originalFetch;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: originalRandomUUID,
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockReduxState = { gps: { latitude: 35.6789, longitude: 139.1234 } };
  mockDispatch = jest.fn();
  mockLastErrorProps = null;
  randomUUIDMock.mockReturnValue(IDEMPOTENCY_KEY);
  (useAccount as jest.Mock).mockReturnValue({
    isConnected: false,
    address: undefined,
    chainId: undefined,
  });
});

describe('NewMintModal — signal POST idempotency', () => {
  it('retries a response-loss ambiguity explicitly with the same key and exact body, then applies facts once', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('connection reset after commit'))
      .mockResolvedValueOnce(response(201, signal));

    render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitLight();

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('retry-post')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(randomUUIDMock).toHaveBeenCalledTimes(1);
    expect(signalInsertCalls()).toHaveLength(0);
    expect(tracker.track).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('retry-post'));
    });
    await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstInit = fetchMock.mock.calls[0][1] as RequestInit;
    const retryInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(firstInit.headers).toEqual(
      expect.objectContaining({
        'Idempotency-Key': '11111111-1111-4111-8111-111111111111',
      }),
    );
    expect(retryInit.headers).toEqual(firstInit.headers);
    expect(retryInit.body).toBe(firstInit.body);
    expect(firstInit.body).toBe(
      JSON.stringify({
        latitude: 35.6789,
        longitude: 139.1234,
        message: '私です',
      }),
    );
    expect(randomUUIDMock).toHaveBeenCalledTimes(1);
    expect(signalInsertCalls()).toEqual([{ type: 'signal/insert', payload: signal }]);
    expect(tracker.track).toHaveBeenCalledTimes(1);
    expect(tracker.track).toHaveBeenCalledWith('signal_posted', {
      has_parent: false,
      parent_type: null,
    });
  });

  it('keeps the frozen Light attempt retryable when the wallet auto-connects after an ambiguous response', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('connection reset after commit'))
      .mockResolvedValueOnce(response(201, signal));
    const onClose = jest.fn();

    const { rerender } = render(<NewMintModal isOpen onClose={onClose} />);
    await submitLight();
    await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());
    const initialRequest = fetchMock.mock.calls[0][1] as RequestInit;

    // wagmi can finish reconnecting while the error dialog is open. That changes
    // the submit epoch/mode for any NEW submit, but must not abandon the already
    // frozen wallet-less POST attempt.
    act(() => {
      (useAccount as jest.Mock).mockReturnValue({
        isConnected: true,
        address: '0xabc',
        chainId: 11155111,
      });
      rerender(<NewMintModal isOpen onClose={onClose} />);
    });

    expect(screen.getByTestId('retry-post')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('retry-post'));
    });

    await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryRequest = fetchMock.mock.calls[1][1] as RequestInit;
    expect(retryRequest.headers).toEqual(initialRequest.headers);
    expect(retryRequest.body).toBe(initialRequest.body);
    expect(randomUUIDMock).toHaveBeenCalledTimes(1);
    expect(signalInsertCalls()).toHaveLength(1);
    expect(tracker.track).toHaveBeenCalledTimes(1);
  });

  it('turns a hung POST into an explicit retry after 15 seconds without replacing the attempt', async () => {
    jest.useFakeTimers();
    try {
      fetchMock
        .mockImplementationOnce(
          (_input: RequestInfo | URL, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => reject(new DOMException('Timed out', 'AbortError')),
                { once: true },
              );
            }),
        )
        .mockResolvedValueOnce(response(201, signal));

      render(<NewMintModal isOpen onClose={jest.fn()} />);
      await submitLight();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('error-dialog')).not.toBeInTheDocument();

      await act(async () => {
        jest.advanceTimersByTime(15_000);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByTestId('error-dialog')).toBeInTheDocument();
      expect(screen.getByTestId('retry-post')).toBeInTheDocument();
      expect(randomUUIDMock).toHaveBeenCalledTimes(1);

      const initialRequest = fetchMock.mock.calls[0][1] as RequestInit;
      await act(async () => {
        fireEvent.click(screen.getByTestId('retry-post'));
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const retryRequest = fetchMock.mock.calls[1][1] as RequestInit;
      expect(retryRequest.headers).toEqual(initialRequest.headers);
      expect(retryRequest.body).toBe(initialRequest.body);
      expect(randomUUIDMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('success-dialog')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([409, 410])('does not offer a retry for HTTP %s', async (status) => {
    fetchMock.mockResolvedValueOnce(response(status, { message: 'Do not retry this key' }));

    render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitLight();

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.queryByTestId('retry-post')).not.toBeInTheDocument();
    expect(mockLastErrorProps?.onRetry).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signalInsertCalls()).toHaveLength(0);
    expect(tracker.track).not.toHaveBeenCalled();
  });

  it.each([429, 503] as const)(
    'gates HTTP %s until its deadline, never auto-posts, then explicitly reuses the frozen attempt',
    async (status) => {
      let now = RETRY_RECEIVED_AT;
      const dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        fetchMock
          .mockResolvedValueOnce(
            response(
              status,
              {
                error: status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVICE_UNAVAILABLE',
                retryAfter: 3_600,
                requestId: SERVER_INCIDENT_ID,
              },
              {
                'Retry-After': '3600',
                'X-Request-Id': SERVER_INCIDENT_ID,
              },
            ),
          )
          .mockResolvedValueOnce(response(201, signal));

        render(<NewMintModal isOpen onClose={jest.fn()} />);
        await submitLight();

        await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());
        expect(mockLastErrorProps?.retryIssue).toMatchObject({
          status,
          requiresManualRetry: true,
          incident: { source: 'server-header', id: SERVER_INCIDENT_ID },
          retry: {
            afterSeconds: 3_600,
            retryAtClientMs: RETRY_RECEIVED_AT + 3_600_000,
          },
        });
        expect(screen.getByTestId('retry-post')).toBeDisabled();
        const retry = mockLastErrorProps?.onRetry;
        expect(retry).toEqual(expect.any(Function));

        // Defense-in-depth: invoking a captured handler cannot bypass the UI gate.
        await act(async () => {
          await retry?.();
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        now += 3_600_000;
        await act(async () => {
          await Promise.resolve();
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        await act(async () => {
          await retry?.();
        });
        await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const firstInit = fetchMock.mock.calls[0][1] as RequestInit;
        const retryInit = fetchMock.mock.calls[1][1] as RequestInit;
        expect(retryInit.headers).toEqual(firstInit.headers);
        expect(retryInit.body).toBe(firstInit.body);
        expect(randomUUIDMock).toHaveBeenCalledTimes(1);
        expect(signalInsertCalls()).toHaveLength(1);
        expect(tracker.track).toHaveBeenCalledTimes(1);
      } finally {
        dateNow.mockRestore();
      }
    },
  );

  it('uses a safe 60-second client fallback when a 503 retry contract is malformed', async () => {
    const dateNow = jest.spyOn(Date, 'now').mockReturnValue(RETRY_RECEIVED_AT);
    randomUUIDMock
      .mockReset()
      .mockReturnValueOnce(IDEMPOTENCY_KEY)
      .mockReturnValueOnce(CLIENT_INCIDENT_ID);
    try {
      fetchMock.mockResolvedValueOnce(
        response(
          503,
          {
            message: 'upstream details',
            retryAfter: 3_601,
            requestId: 'not-a-uuid',
          },
          {
            'Retry-After': '3601',
            'X-Request-Id': 'not-a-uuid',
          },
        ),
      );

      render(<NewMintModal isOpen onClose={jest.fn()} />);
      await submitLight();

      await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());
      expect(mockLastErrorProps?.errorMessage).toBe(
        'Light posting is temporarily unavailable. Retry manually after the waiting period.',
      );
      expect(mockLastErrorProps?.errorMessage).not.toContain('upstream details');
      expect(mockLastErrorProps?.retryIssue).toMatchObject({
        status: 503,
        incident: { source: 'client', id: CLIENT_INCIDENT_ID },
        retry: {
          afterSeconds: 60,
          retryAtClientMs: RETRY_RECEIVED_AT + 60_000,
        },
      });
      expect(randomUUIDMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('keeps one key and body while replacing a 429 gate with a later 503 gate', async () => {
    let now = RETRY_RECEIVED_AT;
    const dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      fetchMock
        .mockRejectedValueOnce(new TypeError('response lost after commit'))
        .mockResolvedValueOnce(
          response(
            429,
            {
              error: 'RATE_LIMIT_EXCEEDED',
              retryAfter: 1,
              requestId: SERVER_INCIDENT_ID,
            },
            {
              'Retry-After': '1',
              'X-Request-Id': SERVER_INCIDENT_ID,
            },
          ),
        )
        .mockResolvedValueOnce(
          response(
            503,
            {
              error: 'SERVICE_UNAVAILABLE',
              retryAfter: 2,
              requestId: SECOND_SERVER_INCIDENT_ID,
            },
            {
              'Retry-After': '2',
              'X-Request-Id': SECOND_SERVER_INCIDENT_ID,
            },
          ),
        )
        .mockResolvedValueOnce(response(201, signal));

      render(<NewMintModal isOpen onClose={jest.fn()} />);
      await submitLight();
      await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());

      await act(async () => {
        await mockLastErrorProps?.onRetry?.();
      });
      await waitFor(() => expect(mockLastErrorProps?.retryIssue?.status).toBe(429));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const retryCapturedBeforeSecondGate = mockLastErrorProps?.onRetry;

      now += 1_000;
      await act(async () => {
        await retryCapturedBeforeSecondGate?.();
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await waitFor(() =>
        expect(mockLastErrorProps?.retryIssue).toMatchObject({
          status: 503,
          incident: { id: SECOND_SERVER_INCIDENT_ID },
          retry: { retryAtClientMs: RETRY_RECEIVED_AT + 3_000 },
        }),
      );

      // Even a handler captured under the first gate reads the current attempt
      // and cannot bypass the later server deadline.
      await act(async () => {
        await retryCapturedBeforeSecondGate?.();
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      now += 2_000;
      await act(async () => {
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      await act(async () => {
        await mockLastErrorProps?.onRetry?.();
      });
      await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());

      expect(fetchMock).toHaveBeenCalledTimes(4);
      const requestInits = fetchMock.mock.calls.map((call) => call[1] as RequestInit);
      expect(requestInits[1].headers).toEqual(requestInits[0].headers);
      expect(requestInits[2].headers).toEqual(requestInits[0].headers);
      expect(requestInits[3].headers).toEqual(requestInits[0].headers);
      expect(requestInits[1].body).toBe(requestInits[0].body);
      expect(requestInits[2].body).toBe(requestInits[0].body);
      expect(requestInits[3].body).toBe(requestInits[0].body);
      expect(randomUUIDMock).toHaveBeenCalledTimes(1);
      expect(signalInsertCalls()).toHaveLength(1);
      expect(tracker.track).toHaveBeenCalledTimes(1);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('abandons a gated attempt on close and creates a new key only for a new post', async () => {
    let now = RETRY_RECEIVED_AT;
    const dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now);
    randomUUIDMock
      .mockReset()
      .mockReturnValueOnce(IDEMPOTENCY_KEY)
      .mockReturnValueOnce(SECOND_IDEMPOTENCY_KEY);
    const onClose = jest.fn();

    try {
      fetchMock
        .mockResolvedValueOnce(
          response(
            429,
            {
              error: 'RATE_LIMIT_EXCEEDED',
              retryAfter: 1,
              requestId: SERVER_INCIDENT_ID,
            },
            {
              'Retry-After': '1',
              'X-Request-Id': SERVER_INCIDENT_ID,
            },
          ),
        )
        .mockResolvedValueOnce(response(201, signal));

      const { rerender } = render(<NewMintModal isOpen onClose={onClose} />);
      await submitLight();
      await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());
      const abandonedRetry = mockLastErrorProps?.onRetry;

      fireEvent.click(screen.getByTestId('close-error'));
      expect(onClose).toHaveBeenCalledTimes(1);
      rerender(<NewMintModal isOpen={false} onClose={onClose} />);
      rerender(<NewMintModal isOpen onClose={onClose} />);

      now += 1_000;
      await act(async () => {
        await abandonedRetry?.();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('retry-post')).not.toBeInTheDocument();

      await submitLight();
      await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstHeaders = fetchMock.mock.calls[0][1]?.headers;
      const secondHeaders = fetchMock.mock.calls[1][1]?.headers;
      expect(firstHeaders).toEqual(expect.objectContaining({ 'Idempotency-Key': IDEMPOTENCY_KEY }));
      expect(secondHeaders).toEqual(
        expect.objectContaining({ 'Idempotency-Key': SECOND_IDEMPOTENCY_KEY }),
      );
      expect(randomUUIDMock).toHaveBeenCalledTimes(2);
    } finally {
      dateNow.mockRestore();
    }
  });

  it('uses the existing synchronous submit lock to collapse a retry double-click', async () => {
    let resolveRetry: (value: Response) => void = () => {};
    fetchMock
      .mockRejectedValueOnce(new TypeError('ambiguous response loss'))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveRetry = resolve;
          }),
      );

    render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitLight();
    await waitFor(() => expect(screen.getByTestId('retry-post')).toBeInTheDocument());

    const retry = mockLastErrorProps?.onRetry;
    expect(retry).toEqual(expect.any(Function));
    act(() => {
      void retry?.();
      void retry?.();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(mockLastErrorProps?.isRetrying).toBe(true));

    await act(async () => {
      resolveRetry(response(201, signal));
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('success-dialog')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(randomUUIDMock).toHaveBeenCalledTimes(1);
    expect(signalInsertCalls()).toHaveLength(1);
    expect(tracker.track).toHaveBeenCalledTimes(1);
  });
});

// #50 PR9b: the dialog copy comes from the response `code`; English keeps the server text.
describe('NewMintModal — Light post error copy by code', () => {
  const jaMessages = clientMessages('ja');
  const renderInJapanese = () =>
    render(<NewMintModal isOpen onClose={jest.fn()} />, {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <NextIntlClientProvider locale="ja" messages={jaMessages}>
          {children}
        </NextIntlClientProvider>
      ),
    });
  const blankMessage = () =>
    response(400, {
      error: 'Message cannot be empty after sanitization',
      code: 'EMPTY_MESSAGE',
      requestId: SERVER_INCIDENT_ID,
    });

  it('shows the code’s Japanese sentence instead of the server text', async () => {
    fetchMock.mockResolvedValueOnce(blankMessage());

    renderInJapanese();
    await submitLight();

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(mockLastErrorProps?.errorMessage).toBe(
      '空白では、のろしを上げられません。ことばを綴って、もう一度お試しください。',
    );
  });

  it('falls back to the generic Japanese sentence for a code without its own copy', async () => {
    fetchMock.mockResolvedValueOnce(
      response(400, {
        error: 'parentId must be a non-empty string',
        code: 'INVALID_REQUEST',
        requestId: SERVER_INCIDENT_ID,
      }),
    );

    renderInJapanese();
    await submitLight();

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(mockLastErrorProps?.errorMessage).toBe('のろしを上げられませんでした。');
  });

  it('keeps showing the server text in English', async () => {
    fetchMock.mockResolvedValueOnce(blankMessage());

    render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitLight();

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(mockLastErrorProps?.errorMessage).toBe('Message cannot be empty after sanitization');
  });
});
