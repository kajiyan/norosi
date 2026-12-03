/**
 * NewMintModal × iOS composition-safe mode の統合テスト。
 *
 * 契約（計画: ios-mint-android-valiant-scroll.md）:
 * - hasDraftText: 空欄から最初の語を変換中でも送信ボタンに到達できる
 * - handleSubmit は prepareSubmit() の解決値を payload（executeMint の text）に使う
 * - prepare 待機中のユーザー close は遮断され、最終送信は 1 回だけ
 * - 外部 isOpen=false（attempt token 失効）後は送信・認証ゼロ
 * - 同期ロックで二重タップでも送信 1 回
 * - committed が空（変換キャンセル）なら送信しない
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { tracker } from '@/lib/analytics';
import type { ProcessedToken } from '@/types/mapTypes';

/* eslint-disable no-var */
// jest.mock factory から参照するため var + mock プレフィックス（hoisting 対応）
var mockPrepareSubmit: jest.Mock;
var mockReduxState: { gps: { latitude: number; longitude: number } | null };
var mockDispatch: jest.Mock;
var mockTxConfirmed: boolean;
var mockTransactionConfirmation: {
  originalHash: string;
  transactionHash: string;
} | null;
var mockTransactionFailure: {
  originalHash: string;
  transactionHash: string;
  kind: string;
  message: string;
} | null;
var mockMapCapture: {
  mapDataUrl: string | null;
  capturePosition: { latitude: number; longitude: number } | null;
};
var mockRelayProps: { isOnChain: boolean } | null;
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
  // isMapCaptureFresh / MAP_CAPTURE_MAX_DRIFT_METERS は実物（純関数）を使う
  ...jest.requireActual('@/hooks/useMapPreCapture'),
  useMapPreCapture: () => ({
    mapDataUrl: mockMapCapture.mapDataUrl,
    capturePosition: mockMapCapture.capturePosition,
    isCapturing: false,
    handleCaptured: jest.fn(),
    handleError: jest.fn(),
  }),
}));

const executeMintMock = jest.fn();
const authenticateMock = jest.fn();
/* eslint-disable no-var */
var mockIsAuthenticated = true;
/* eslint-enable no-var */
jest.mock('@/hooks', () => ({
  useMintingLogic: () => ({
    handleMint: executeMintMock,
    loadingStage: 'idle',
    txConfirmed: mockTxConfirmed,
    transactionConfirmation:
      mockTransactionConfirmation ??
      (mockTxConfirmed ? { originalHash: '0xhash', transactionHash: '0xhash' } : null),
    transactionFailure: mockTransactionFailure,
    transactionStatusUnknown: null,
    recheckTransactionStatus: jest.fn(),
  }),
  useSiweAuth: () => ({
    isAuthenticated: mockIsAuthenticated,
    isAuthenticating: false,
    authenticate: authenticateMock,
    cancelAuthentication: jest.fn(),
  }),
}));
// useTargetChainSwitch is imported directly (not via '@/hooks'); stub it so this
// test doesn't need a ToastProvider (the real hook calls useToast).
jest.mock('@/hooks/useTargetChainSwitch', () => ({
  useTargetChainSwitch: () => ({ onSwitchNetwork: jest.fn(), isSwitching: false }),
}));

jest.mock('@/components/features/mint-animation/RasterMapCapture', () => ({
  RasterMapCapture: () => null,
}));
jest.mock('@/components/features/MintSuccessDialog', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    MintSuccessDialog: ({
      isOpen,
      mintData,
    }: {
      isOpen: boolean;
      mintData: { latitude: number; longitude: number; mapDataUrl?: string } | null;
    }) =>
      isOpen
        ? ReactActual.createElement('div', {
            'data-testid': 'success-dialog',
            'data-lat': String(mintData?.latitude),
            'data-lng': String(mintData?.longitude),
            'data-map': String(mintData?.mapDataUrl),
          })
        : null,
  };
});
jest.mock('@/components/features/MintErrorDialog', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    MintErrorDialog: ({ isOpen, errorMessage }: { isOpen: boolean; errorMessage: string }) =>
      isOpen
        ? ReactActual.createElement(
            'div',
            { 'data-testid': 'error-dialog', 'data-message': errorMessage },
            errorMessage,
          )
        : null,
  };
});

// Dialog content は軽量スタブに差し替え、genkouyoushiRef へ prepareSubmit ハンドルを注入する
jest.mock('@/components/features/MintDialogContent', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    MintDialogContent: (props: {
      isOpen: boolean;
      onClose: () => void;
      onSubmit: () => void;
      canSubmit: boolean;
      isSubmitting: boolean;
      genkouyoushiRef?: React.Ref<{ prepareSubmit: () => Promise<string> }>;
      onDraftStateChange?: (b: boolean) => void;
    }) => {
      ReactActual.useImperativeHandle(
        props.genkouyoushiRef ?? null,
        () => ({ prepareSubmit: (...args: unknown[]) => mockPrepareSubmit(...args) }),
        [],
      );
      if (!props.isOpen) return null;
      return (
        <div>
          <button data-testid="draft-on" onClick={() => props.onDraftStateChange?.(true)} />
          <button data-testid="submit" disabled={!props.canSubmit} onClick={props.onSubmit} />
          <button data-testid="cancel" disabled={props.isSubmitting} onClick={props.onClose} />
          <span data-testid="submitting">{String(props.isSubmitting)}</span>
        </div>
      );
    },
  };
});
// リレー（一時投稿のリレー）の画面も、送信ボタンと prepareSubmit ハンドルだけのスタブにする
jest.mock('@/components/features/RelayMintDialogContent', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    RelayMintDialogContent: (props: {
      isOpen: boolean;
      isOnChain: boolean;
      onSubmit: () => void;
      canSubmit: boolean;
      genkouyoushiRef?: React.Ref<{ prepareSubmit: () => Promise<string> }>;
      onDraftStateChange?: (b: boolean) => void;
    }) => {
      mockRelayProps = props;
      ReactActual.useImperativeHandle(
        props.genkouyoushiRef ?? null,
        () => ({ prepareSubmit: (...args: unknown[]) => mockPrepareSubmit(...args) }),
        [],
      );
      if (!props.isOpen) return null;
      return (
        <div>
          <button data-testid="draft-on" onClick={() => props.onDraftStateChange?.(true)} />
          <button data-testid="submit" disabled={!props.canSubmit} onClick={props.onSubmit} />
        </div>
      );
    },
  };
});

import NewMintModal from '../NewMintModal';

const clickSubmit = () =>
  act(() => {
    fireEvent.click(screen.getByTestId('submit'));
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockRelayProps = null;
  mockReduxState = { gps: { latitude: 35.6789, longitude: 139.1234 } };
  mockIsAuthenticated = true;
  mockPrepareSubmit = jest.fn().mockResolvedValue('私です');
  mockDispatch = jest.fn();
  mockTxConfirmed = false;
  mockTransactionConfirmation = null;
  mockTransactionFailure = null;
  mockMapCapture = { mapDataUrl: null, capturePosition: null };
  executeMintMock.mockResolvedValue({ success: true, hash: '0xhash' });
  (useAccount as jest.Mock).mockReturnValue({
    isConnected: true,
    address: '0xabc',
    chainId: getChainId(),
  });
});

describe('privacy 開示配線 (#312)', () => {
  it('chain mode（signal 親＋範囲内）で RelayMintDialogContent へ isOnChain=false を渡す（off-chain relay）', () => {
    render(
      <NewMintModal
        isOpen
        onClose={jest.fn()}
        selectedToken={
          {
            id: 'sig_x',
            tokenId: '99',
            numericColorIndex: 1,
            refCount: '0',
          } as unknown as ProcessedToken
        }
        isParentInRange
      />,
    );
    expect(mockRelayProps?.isOnChain).toBe(false);
  });
});

describe('NewMintModal × prepareSubmit 統合', () => {
  it('空欄から変換中（hasDraftText）でも送信でき、payload は prepareSubmit の解決値になる', async () => {
    render(<NewMintModal isOpen onClose={jest.fn()} />);

    // text は空 → 本来 disabled。draft 通知で有効化される
    expect(screen.getByTestId('submit')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    expect(screen.getByTestId('submit')).toBeEnabled();

    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    expect(executeMintMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '私です', latitude: 35.6789, longitude: 139.1234 }),
      expect.anything(),
      expect.any(Function), // isStillValid（送信コンテキスト検証コールバック）
    );
  });

  it('committed が空（変換キャンセル）なら送信せず、preparing 状態も解除される', async () => {
    mockPrepareSubmit.mockResolvedValue('');
    render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });

    clickSubmit();
    await waitFor(() => expect(screen.getByTestId('submitting')).toHaveTextContent('false'));
    expect(executeMintMock).not.toHaveBeenCalled();
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('prepare 待機中のユーザー close（Cancel）は遮断され、最終送信は 1 回だけ行われる', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    const onClose = jest.fn();
    render(<NewMintModal isOpen onClose={onClose} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });

    clickSubmit();
    // prepare 待機中: actualIsSubmitting=true → Cancel は disabled（押しても閉じない）
    expect(screen.getByTestId('submitting')).toHaveTextContent('true');
    expect(screen.getByTestId('cancel')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('cancel'));
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      resolvePrepare('こんにちは');
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    expect(executeMintMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'こんにちは' }),
      expect.anything(),
      expect.any(Function), // isStillValid（送信コンテキスト検証コールバック）
    );
  });

  it('prepare 待機中に外部 isOpen=false になったら送信・認証ゼロ（attempt token 失効）', async () => {
    mockIsAuthenticated = false; // 認証が呼ばれ「ない」ことを観測するため未認証にする
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    const onClose = jest.fn();
    const { rerender } = render(<NewMintModal isOpen onClose={onClose} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });

    clickSubmit();
    // 外部要因でダイアログが閉じられる（親が isOpen を落とす）
    rerender(<NewMintModal isOpen={false} onClose={onClose} />);

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {}); // マイクロタスク flush

    expect(executeMintMock).not.toHaveBeenCalled();
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('prepare 待機中に Mint↔Relay のコンテンツ差替（DialogContent 強制 unmount）が起きたら送信・認証ゼロ', async () => {
    mockIsAuthenticated = false; // 認証が呼ばれないことも観測する
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    const selectedToken = {
      id: 'sig_1',
      tokenId: '1',
      h3r8: '',
      refCount: '0',
      numericColorIndex: 1,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    // isConnected=true → on-chain 判定 (isOnChainSubmit) は signal 親(sig_ 接頭辞)が
    // 範囲内かどうかに依存。isParentInRange=false で chainMode=false から開始
    const { rerender } = render(
      <NewMintModal
        isOpen
        onClose={jest.fn()}
        selectedToken={selectedToken}
        isParentInRange={false}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();

    // 親が範囲内に入る → isChainMode=true →
    // layout effect が submitEpochRef を進め、await 後の世代照合で送信が中止される
    rerender(
      <NewMintModal isOpen onClose={jest.fn()} selectedToken={selectedToken} isParentInRange />,
    );

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
    expect(authenticateMock).not.toHaveBeenCalled();
  });

  it('二重タップでも同期ロックにより送信は 1 回', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });

    // 1 回目のクリック直後・re-render 前に 2 回目が来ても同期ロックで弾く
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
      fireEvent.click(screen.getByTestId('submit'));
    });
    expect(mockPrepareSubmit).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePrepare('やあ');
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
  });
});

describe('submitEpochRef: 選んだ親の差し替え（親を送るのは一時投稿のリレーだけ）', () => {
  // 5巡目レビュー修正（同一モードのまま親が差し替わったら送らない）は、親を送る一時投稿の
  // リレーで守る。オンチェーンのミントは親を送らないので、親が変わっても消えても取り消さない。
  const token = (id: string) =>
    ({
      id,
      tokenId: id,
      h3r8: '8a2f5a0cba7ffff',
      refCount: '0',
      numericColorIndex: 1,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;

  // 一時投稿（POST /api/signals）を観測する。答えは返さない（送ったかどうかと本文だけを見る）。
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn(() => new Promise(() => {}));
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function submitWhileParentChanges(from: unknown, to: unknown, isParentInRange: boolean) {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    const { rerender } = render(
      <NewMintModal
        isOpen
        onClose={jest.fn()}
        selectedToken={from as ProcessedToken}
        isParentInRange={isParentInRange}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    rerender(
      <NewMintModal
        isOpen
        onClose={jest.fn()}
        selectedToken={to as ProcessedToken}
        isParentInRange={isParentInRange}
      />,
    );
    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});
  }

  it('一時投稿のリレーで、prepare 待機中に親が sig_1 → sig_2 に差し替わったら送らない', async () => {
    await submitWhileParentChanges(token('sig_1'), token('sig_2'), true);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('一時投稿のリレーは、親のオブジェクトが作り直されても id が同じなら、その親を付けて送る（identity 誤爆防止）', async () => {
    await submitWhileParentChanges(token('sig_1'), token('sig_1'), true);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/signals');
    expect(JSON.parse(init.body as string)).toEqual(
      expect.objectContaining({ parentId: 'sig_1', message: '遅れて確定' }),
    );
  });

  it('オンチェーンのミントは親を送らないので、prepare 待機中に親が差し替わっても送る', async () => {
    await submitWhileParentChanges(token('42'), token('43'), true);

    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    expect(executeMintMock.mock.calls[0][0]).toEqual({
      text: '遅れて確定',
      latitude: 35.6789,
      longitude: 139.1234,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('送信中（署名やウォレットの待ち）に選んだ NFT が地図のキャッシュから消えても、オンチェーンのミントは取り消さない', async () => {
    executeMintMock.mockImplementation(() => new Promise(() => {}));
    const { rerender } = render(
      <NewMintModal isOpen onClose={jest.fn()} selectedToken={token('42')} />,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    const isStillValid = executeMintMock.mock.calls[0][2] as () => boolean;
    expect(isStillValid()).toBe(true);

    // 30 秒ごとの地図のキャッシュ掃除で、遠くの選択中 NFT が消える（selectedToken が null に）
    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={null} />);

    expect(isStillValid()).toBe(true);
  });
});

describe('submitEpochRef: 範囲の判定（天気の聞き直しで動く）', () => {
  const parent = (id: string) =>
    ({
      id,
      tokenId: id,
      h3r8: '8a2f5a0cba7ffff',
      refCount: '0',
      numericColorIndex: 1,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;

  async function submitAndCapture(selectedToken: ReturnType<typeof parent>) {
    executeMintMock.mockImplementation(() => new Promise(() => {}));
    const rendered = render(
      <NewMintModal isOpen onClose={jest.fn()} selectedToken={selectedToken} />,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    const isStillValid = executeMintMock.mock.calls[0][2] as () => boolean;
    expect(isStillValid()).toBe(true);
    return { ...rendered, isStillValid };
  }

  it('NFT を選んだ通常ミントは、送信中に範囲の判定が変わっても取り消さない（送る中身は同じ）', async () => {
    const nft = parent('42');
    const { rerender, isStillValid } = await submitAndCapture(nft);

    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={nft} isParentInRange />);

    expect(isStillValid()).toBe(true);
  });

  it('のろしを選んでいて範囲に入ると取り消す（ミントから一時投稿のリレーに変わる）', async () => {
    const signal = parent('sig_1700000000_abc');
    const { rerender, isStillValid } = await submitAndCapture(signal);

    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={signal} isParentInRange />);

    expect(isStillValid()).toBe(false);
  });
});

describe('submitEpochRef: ウォレットアカウント切替（6巡目レビュー修正）', () => {
  it('prepare 待機中に isConnected のまま address が変わったら送信・認証ゼロ', async () => {
    mockIsAuthenticated = false; // 認証が呼ばれないことも観測する
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();

    // ウォレット内でのアカウント切替（isConnected は true のまま）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
    expect(authenticateMock).not.toHaveBeenCalled();
  });
});

describe('submitEpochRef: 非同期境界での再検証（7巡目レビュー修正）', () => {
  it('認証（authenticate）の待機中にアカウントが切り替わったら送信ゼロ', async () => {
    mockIsAuthenticated = false;
    let resolveAuth: (ok: boolean) => void = () => {};
    authenticateMock.mockImplementation(() => new Promise<boolean>((res) => (resolveAuth = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    // prepare（既定で即 resolve）→ handleMint → authenticate が pending になる
    await act(async () => {});

    // ウォレット内でのアカウント切替（isConnected は true のまま）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolveAuth(true);
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('executeMint へ渡る isStillValid コールバックが、待機中のアカウント切替で false を返す', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // useMintingLogic が署名 API 応答後・ウォレット署名直前に呼ぶ検証コールバック
    const isStillValid = executeMintMock.mock.calls[0][2] as () => boolean;
    expect(isStillValid()).toBe(true);

    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    expect(isStillValid()).toBe(false);

    await act(async () => {
      resolveMint({ success: false, cancelled: true });
    });
  });
});

describe('ウォレット署名成功後の失効（11巡目レビュー修正）', () => {
  const successResult = {
    success: true,
    hash: '0xhash',
    computedColorIndex: { id: 1, source: 'weather' },
    computedElevation: { value: 10, source: 'api' },
  };

  it('署名待機中に失効しても、確定時の事実（Redux insert）は記録され成功ダイアログだけが抑制される', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // ウォレットポップアップの待機中（最長の窓）にアカウント切替
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolveMint(successResult);
    });

    // tx 確認 → 事実（insert）は記録、UI（成功ダイアログ）は epoch 不一致で抑制
    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });

  it('失効していなければ従来どおり確認後に Redux insert と成功ダイアログの両方が走る（control）', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint(successResult);
    });

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.getByTestId('success-dialog')).not.toBeNull();
  });

  // 地図のキャッシュ掃除（30 秒ごと）は、遠くの選択中 NFT を消す（selectedToken が null に）。
  // 通常ミントには親が入らないので、送信後の結果の表示には関係しない。
  const farNft = {
    id: '42',
    tokenId: '42',
    h3r8: '',
    refCount: '0',
    numericColorIndex: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;

  it('送信後に選んだ NFT が地図のキャッシュから消えても、確定時に成功ダイアログが出る', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} selectedToken={farNft} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint(successResult);
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={null} />);

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={null} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.getByTestId('success-dialog')).not.toBeNull();
  });

  it('送信後に選んだ NFT が消えてから revert しても、失敗ダイアログが出る', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} selectedToken={farNft} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint(successResult);
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={null} />);

    mockTransactionFailure = {
      originalHash: '0xhash',
      transactionHash: '0xhash',
      kind: 'reverted',
      message: 'The mint transaction reverted on-chain.',
    };
    rerender(<NewMintModal isOpen onClose={jest.fn()} selectedToken={null} />);

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
  });

  it('送信後に範囲の判定が変わっても（天気の聞き直しなど）、確定時に成功ダイアログが出る', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // tx は送信済み（ハッシュが返った）
    await act(async () => {
      resolveMint(successResult);
    });
    // 確認待ちのあいだに、天気の答えでリレー範囲の判定が変わる
    rerender(<NewMintModal isOpen onClose={jest.fn()} isParentInRange />);

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} isParentInRange />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.getByTestId('success-dialog')).not.toBeNull();
  });
});

describe('外部 close と確定 tx の事実/UI 分離（13巡目レビュー修正）', () => {
  it('pendingToken セット後の外部 close: receipt 到着で事実（insert）は記録され、成功ダイアログは出ない', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // 失効なしで成功 → pendingToken がセットされる
    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });

    // receipt 到着前に外部 close（親が isOpen を落とす）
    rerender(<NewMintModal isOpen={false} onClose={jest.fn()} />);

    // その後の tx 確認 → 事実（insert / analytics）は記録、成功ダイアログは epoch 不一致で抑制
    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen={false} onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });

  it('外部 close と receipt が同じ commit に入っても、insert は走りダイアログは出ない（stale closure 非依存）', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });

    // isOpen=false と txConfirmed=true を同一 rerender（同一 commit の effect flush）で与える
    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen={false} onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });
});

describe('成功アニメーションの座標は送信時に確定（14巡目レビュー修正）', () => {
  const successResult = {
    success: true,
    hash: '0xhash',
    computedColorIndex: { id: 1, source: 'weather' },
    computedElevation: { value: 10, source: 'api' },
  };

  it('送信後に GPS が移動してから確定しても、送信時の座標が表示される', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit(); // 送信時 GPS = 35.6789 / 139.1234
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint(successResult);
    });

    // 確認待ち中に AR で移動（GPS が現在地 B に更新される）
    mockReduxState = { gps: { latitude: 40.0, longitude: 141.0 } };
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    const dialog = screen.getByTestId('success-dialog');
    expect(dialog.getAttribute('data-lat')).toBe('35.6789'); // B（40.0）ではなく送信時 A
    expect(dialog.getAttribute('data-lng')).toBe('139.1234');
  });

  it('確定時に GPS が null でも、事実（insert）は記録され送信時座標でダイアログが出る', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveMint(successResult);
    });

    // 確定の瞬間に GPS が一時的に null（txConfirmed は一度しか来ない）
    mockReduxState = { gps: null };
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    const dialog = screen.getByTestId('success-dialog');
    expect(dialog.getAttribute('data-lat')).toBe('35.6789');
  });
});

describe('事前キャプチャ地図の鮮度判定（15巡目レビュー修正）', () => {
  const successResult = {
    success: true,
    hash: '0xhash',
    computedColorIndex: { id: 1, source: 'weather' },
    computedElevation: { value: 10, source: 'api' },
  };

  const submitAndConfirm = async (rerenderModal: (ui: React.ReactElement) => void) => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveMint(successResult);
    });
    mockTxConfirmed = true;
    rerenderModal(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});
  };

  it('A で地図取得後に B へ移動して送信 → stale な地図は渡されず、座標は送信時 B になる', async () => {
    mockMapCapture = {
      mapDataUrl: 'data:image/png;base64,MAP_A',
      capturePosition: { latitude: 35.6789, longitude: 139.1234 }, // A で取得済み
    };
    // 入力中に B へ移動（>> 50m）してから送信
    mockReduxState = { gps: { latitude: 35.8, longitude: 139.1234 } };

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitAndConfirm(rerender);

    const dialog = screen.getByTestId('success-dialog');
    expect(dialog.getAttribute('data-map')).toBe('undefined'); // stale 地図は不使用（再取得へ）
    expect(dialog.getAttribute('data-lat')).toBe('35.8'); // 送信時座標 B
  });

  it('移動が GPS ジッタ範囲内（<50m）なら事前キャプチャを使う（control）', async () => {
    mockMapCapture = {
      mapDataUrl: 'data:image/png;base64,MAP_A',
      capturePosition: { latitude: 35.6789, longitude: 139.1234 },
    };
    // ~11m 北（0.0001°）— ジッタ相当
    mockReduxState = { gps: { latitude: 35.679, longitude: 139.1234 } };

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    await submitAndConfirm(rerender);

    expect(screen.getByTestId('success-dialog').getAttribute('data-map')).toBe(
      'data:image/png;base64,MAP_A',
    );
  });
});

describe('wrong-network 復帰ガード（単一チェーン運用）', () => {
  it('接続済みでも chainId が target と異なると on-chain mint を開始しない（fail-closed）', async () => {
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: undefined,
    });
    render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('signal 親が範囲外なら on-chain mint 扱い（正しいチェーンで handleMint が走る）', async () => {
    // effectiveParentInRange=false → isChainMode=false（MintDialogContent スタブ）だが
    // isOnChainSubmit=true。旧 willPostEphemeral では temporary post になり handleMint が
    // 呼ばれなかった回帰の防止。
    render(
      <NewMintModal
        isOpen
        onClose={jest.fn()}
        selectedToken={
          {
            id: 'sig_x',
            tokenId: '99',
            numericColorIndex: 1,
            refCount: '0',
          } as unknown as ProcessedToken
        }
        isParentInRange={false}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();

    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
  });

  it('pre-broadcast: prepare 待機中にチェーンが変わると write（executeMint）を呼ばない', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();

    // 正しいチェーンで開始後、prepare 待機中にウォレットが別チェーンへ（chainEpoch が進む）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: 137,
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('post-broadcast: tx hash 取得後のチェーン変更でも成功ダイアログは表示される（chain epoch は uiEpoch を汚さない）', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    clickSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // executeMint 解決 = broadcast 完了。以降のチェーン変更は送信済み tx の成否を変えない。
    await act(async () => {
      resolveMint({ success: true, hash: '0xhash' });
    });

    // confirmation 待ち中にウォレットが別チェーンへ（chainEpoch は進むが submitEpochRef は不変）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: 137,
    });
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    mockTxConfirmed = true;
    rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    // 事実の記録も成功 UI も走る（アカウント切替の抑制ケースとの対比）
    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.getByTestId('success-dialog')).not.toBeNull();
  });
});

describe('送信済み transaction の最終 outcome', () => {
  const successResult = {
    success: true,
    hash: '0xhash',
    computedColorIndex: { id: 1, source: 'weather' },
    computedElevation: { value: 10, source: 'api' },
  };

  const submitMint = async () => {
    const rendered = render(<NewMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    return rendered;
  };

  it('repriced 成功では replacement hash を事実・analyticsへ一度だけ記録する', async () => {
    executeMintMock.mockResolvedValue(successResult);
    const rendered = await submitMint();

    mockTransactionConfirmation = {
      originalHash: '0xhash',
      transactionHash: '0xreplacement',
    };
    rendered.rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'nft/insert',
          payload: expect.objectContaining({ transactionHash: '0xreplacement' }),
        }),
      ),
    );
    expect(tracker.track).toHaveBeenCalledWith(
      'mint_confirmed',
      expect.objectContaining({ tx_hash: '0xreplacement' }),
    );

    rendered.rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    expect(
      mockDispatch.mock.calls.filter(
        (call) => (call[0] as { type?: string })?.type === 'nft/insert',
      ),
    ).toHaveLength(1);
    expect(
      (tracker.track as jest.Mock).mock.calls.filter((call) => call[0] === 'mint_confirmed'),
    ).toHaveLength(1);
  });

  it('mined revert は成功の事実/UIを作らず、再送信可能なエラーへ遷移する', async () => {
    executeMintMock.mockResolvedValue(successResult);
    const rendered = await submitMint();

    mockTransactionFailure = {
      originalHash: '0xhash',
      transactionHash: '0xhash',
      kind: 'reverted',
      message: 'The mint transaction reverted on-chain.',
    };
    rendered.rerender(<NewMintModal isOpen onClose={jest.fn()} />);

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('error-dialog')).toHaveAttribute(
      'data-message',
      'The mint transaction reverted on-chain.',
    );
    expect(
      mockDispatch.mock.calls.some((call) => (call[0] as { type?: string })?.type === 'nft/insert'),
    ).toBe(false);
    expect(
      (tracker.track as jest.Mock).mock.calls.some((call) => call[0] === 'mint_confirmed'),
    ).toBe(false);
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });

  it('別hashの遅延 outcome は現在のmintへ一切作用しない', async () => {
    const rendered = await submitMint();
    mockTransactionConfirmation = {
      originalHash: '0xstale',
      transactionHash: '0xstale-final',
    };
    mockTransactionFailure = {
      originalHash: '0xstale',
      transactionHash: '0xstale-final',
      kind: 'reverted',
      message: 'stale failure',
    };
    rendered.rerender(<NewMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(
      mockDispatch.mock.calls.some((call) => (call[0] as { type?: string })?.type === 'nft/insert'),
    ).toBe(false);
    expect(
      (tracker.track as jest.Mock).mock.calls.some((call) => call[0] === 'mint_confirmed'),
    ).toBe(false);
    expect(screen.queryByTestId('success-dialog')).toBeNull();
    expect(screen.queryByTestId('error-dialog')).toBeNull();
  });
});
