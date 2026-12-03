/**
 * ChainMintModal × iOS composition-safe mode の統合テスト（NewMintModal と同じ契約）。
 * relay 側は onSubmit が直接 handleMint だった構造を handleSubmit（prepare→handleMint(committed)）
 * に置き換えたため、その payload 伝播と close 遮断を検証する。
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { tracker } from '@/lib/analytics';

/* eslint-disable no-var */
var mockPrepareSubmit: jest.Mock;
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
var mockReduxState: {
  gps: { latitude: number; longitude: number } | null;
  selId: string | null;
  selTok: unknown;
};
var mockRelayProps: { isOnChain: boolean } | null;
/* eslint-enable no-var */

jest.mock('react-redux', () => ({
  useSelector: (sel: (s: unknown) => unknown) => sel(mockReduxState),
}));
jest.mock('@/lib/hooks', () => ({ useAppDispatch: () => mockDispatch }));
/* eslint-disable no-var */
var mockApolloQuery: jest.Mock;
/* eslint-enable no-var */
jest.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({ query: (...args: unknown[]) => mockApolloQuery(...args) }),
}));
jest.mock('@/lib/graphql/queries', () => ({ GET_TREE_INFO: {} }));
jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (s: { gps: unknown }) => s.gps,
  selectLocationFetchStatus: () => 'succeeded',
  fetchCurrentLocation: () => ({ type: 'sensor/fetch' }),
  requestMapCenter: () => ({ type: 'sensor/center' }),
}));
// Controllable cutoff status (default 'ready' so existing tests are unaffected). `let` + a
// lazy arrow avoids the jest.mock hoist TDZ — the value is only read at render time.
let mockCutoffStatus = 'ready';
jest.mock('@/lib/slices/nftMapSlice', () => ({
  selectSelectedTokenId: (s: { selId: unknown }) => s.selId,
  selectProcessedSelectedToken: (s: { selTok: unknown }) => s.selTok,
  selectSessionCutoffStatus: () => mockCutoffStatus,
  insertMintedTokenForSession: (t: unknown) => ({ type: 'nft/insert', payload: t }),
}));
jest.mock('@/lib/slices/appSlice', () => ({
  setMintAnimationActive: (b: unknown) => ({ type: 'app/anim', payload: b }),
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
  useSiweAuth: () => ({ isAuthenticated: true, authenticate: authenticateMock }),
  useEffectiveWeatherColorIndex: () => 3,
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

jest.mock('@/components/features/RelayMintDialogContent', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    RelayMintDialogContent: (props: {
      isOpen: boolean;
      onClose: () => void;
      onSubmit: () => void;
      canSubmit: boolean;
      isSubmitting: boolean;
      isOnChain: boolean;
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
          <button data-testid="cancel" disabled={props.isSubmitting} onClick={props.onClose} />
        </div>
      );
    },
  };
});

import ChainMintModal from '../ChainMintModal';

beforeEach(() => {
  jest.clearAllMocks();
  mockCutoffStatus = 'ready';
  mockRelayProps = null;
  mockReduxState = {
    gps: { latitude: 35.0, longitude: 139.0 },
    selId: 'tok1',
    selTok: {
      id: 'tok1',
      tokenId: '42',
      refCount: '0',
      numericColorIndex: 1,
      treeId: '0',
      numericGeneration: 0,
    },
  };
  mockPrepareSubmit = jest.fn().mockResolvedValue('継承します');
  mockDispatch = jest.fn();
  mockTxConfirmed = false;
  mockTransactionConfirmation = null;
  mockTransactionFailure = null;
  mockMapCapture = { mapDataUrl: null, capturePosition: null };
  mockApolloQuery = jest.fn(async () => ({ data: { trees: [] } }));
  executeMintMock.mockResolvedValue({ success: true, hash: '0xhash' });
  (useAccount as jest.Mock).mockReturnValue({
    isConnected: true,
    address: '0xabc',
    chainId: getChainId(),
  });
});

describe('privacy 開示配線 (#312)', () => {
  it('RelayMintDialogContent へ isOnChain=true を渡す（on-chain relay）', () => {
    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    expect(mockRelayProps?.isOnChain).toBe(true);
  });
});

describe('セッション cutoff ゲート (#323 Phase 2)', () => {
  const OLD_CHAIN = process.env.NEXT_PUBLIC_CHAIN_ID;
  afterEach(() => {
    if (OLD_CHAIN === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
    else process.env.NEXT_PUBLIC_CHAIN_ID = OLD_CHAIN;
  });

  it('stg: cutoff が ready でない間は on-chain 送信を無効化（draft text があっても）', () => {
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002'; // cutoff enabled
    mockCutoffStatus = 'error';
    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    expect(screen.getByTestId('submit')).toBeDisabled();
  });

  it('stg: cutoff ready なら通常どおり送信可能', () => {
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002';
    mockCutoffStatus = 'ready';
    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    expect(screen.getByTestId('submit')).toBeEnabled();
  });
});

describe('ChainMintModal × prepareSubmit 統合', () => {
  it('hasDraftText で送信可能になり、executeMint の text は prepareSubmit の解決値になる', async () => {
    render(<ChainMintModal isOpen onClose={jest.fn()} />);

    expect(screen.getByTestId('submit')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    expect(screen.getByTestId('submit')).toBeEnabled();

    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    expect(executeMintMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '継承します', refTokenId: '42' }),
      expect.anything(),
      expect.any(Function), // isStillValid（送信コンテキスト検証コールバック）
    );
  });

  it('prepare 待機中は Cancel が遮断され、外部 close では送信されない', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );
    const onClose = jest.fn();
    const { rerender } = render(<ChainMintModal isOpen onClose={onClose} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });

    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    expect(screen.getByTestId('cancel')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('cancel'));
    });
    expect(onClose).not.toHaveBeenCalled();

    // 外部 close → attempt 失効 → resolve 後も送信ゼロ
    rerender(<ChainMintModal isOpen={false} onClose={onClose} />);
    await act(async () => {
      resolvePrepare('遅延確定');
    });
    await act(async () => {});
    expect(executeMintMock).not.toHaveBeenCalled();
  });
});

describe('submitEpochRef: ウォレットアカウント切替（6巡目レビュー修正）', () => {
  it('prepare 待機中に isConnected のまま address が変わったら送信ゼロ', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });

    // ウォレット内でのアカウント切替（isConnected は true のまま）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });
});

describe('submitEpochRef: 非同期境界での再検証（7巡目レビュー修正）', () => {
  it('subgraph 照会（fetchTreePrediction）の待機中に親が差し替わったら送信ゼロ', async () => {
    // treeId !== '0' で query が実際に await される親にする
    mockReduxState.selTok = {
      id: 'tok1',
      tokenId: '42',
      refCount: '0',
      numericColorIndex: 1,
      treeId: '5',
      numericGeneration: 1,
    };
    let resolveQuery: (v: unknown) => void = () => {};
    mockApolloQuery.mockImplementation(() => new Promise((res) => (resolveQuery = res)));

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    // prepare（既定で即 resolve）→ handleMint → fetchTreePrediction が pending になる
    await act(async () => {});

    // 親トークンの切替（selectedTokenId の layout effect が epoch を進める）
    mockReduxState.selId = 'tok2';
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolveQuery({ data: { trees: [{ id: '0x1', treeId: '5', totalTokens: '3' }] } });
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });
});

describe('ウォレット署名成功後の失効（11巡目レビュー修正）', () => {
  it('署名待機中に失効しても、確定時の事実（Redux insert）は記録され成功ダイアログだけが抑制される', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // ウォレット待機中にアカウント切替
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xdef',
      chainId: getChainId(),
    });
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });

    mockTxConfirmed = true;
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });
});

describe('成功アニメーションの座標は送信時に確定（14巡目レビュー修正）', () => {
  it('送信後に GPS が移動してから確定しても、送信時の座標が表示され insert も記録される', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1)); // 送信時 GPS = 35.0 / 139.0

    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });

    // 確認待ち中に移動
    mockReduxState.gps = { latitude: 41.0, longitude: 142.0 };
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    mockTxConfirmed = true;
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    expect(mockDispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nft/insert' }));
    const dialog = screen.getByTestId('success-dialog');
    expect(dialog.getAttribute('data-lat')).toBe('35'); // 送信時 A（移動後 41 ではない）
  });
});

describe('事前キャプチャ地図の鮮度判定（15巡目レビュー修正）', () => {
  it('A で地図取得後に B へ移動して送信 → stale な地図は渡されない（relay）', async () => {
    mockMapCapture = {
      mapDataUrl: 'data:image/png;base64,MAP_A',
      capturePosition: { latitude: 35.0, longitude: 139.0 }, // A で取得済み
    };
    // 入力中に移動してから送信
    mockReduxState.gps = { latitude: 35.1, longitude: 139.0 };

    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });
    mockTxConfirmed = true;
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    const dialog = screen.getByTestId('success-dialog');
    expect(dialog.getAttribute('data-map')).toBe('undefined');
    expect(dialog.getAttribute('data-lat')).toBe('35.1'); // 送信時座標
  });
});

describe('wrong-network / 未接続の fail-closed ガード（relay は常に on-chain）', () => {
  const enableAndSubmit = () => {
    act(() => {
      fireEvent.click(screen.getByTestId('draft-on'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('submit'));
    });
  };

  it('chainId が target と異なると handleMint を呼ばない（fail-closed）', async () => {
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: undefined,
    });
    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    enableAndSubmit();
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('未接続では handleMint を呼ばない（!isConnected を明示拒否）', async () => {
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: false,
      address: undefined,
      chainId: undefined,
    });
    render(<ChainMintModal isOpen onClose={jest.fn()} />);
    enableAndSubmit();
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('pre-broadcast: prepare 待機中にチェーンが変わると write（executeMint）を呼ばない', async () => {
    let resolvePrepare: (t: string) => void = () => {};
    mockPrepareSubmit.mockImplementation(
      () => new Promise<string>((res) => (resolvePrepare = res)),
    );

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    enableAndSubmit();

    // 正しいチェーンで開始後、prepare 待機中にウォレットが別チェーンへ（chainEpoch が進む）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: 137,
    });
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    await act(async () => {
      resolvePrepare('遅れて確定');
    });
    await act(async () => {});

    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('post-broadcast: tx hash 取得後のチェーン変更でも確認継続 — insert / mint_confirmed / 成功ダイアログが各 1 回', async () => {
    let resolveMint: (v: unknown) => void = () => {};
    executeMintMock.mockImplementation(() => new Promise((res) => (resolveMint = res)));

    const { rerender } = render(<ChainMintModal isOpen onClose={jest.fn()} />);
    enableAndSubmit();
    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));

    // executeMint 解決 = broadcast 完了。以降のチェーン変更は送信済み tx の成否を変えない。
    await act(async () => {
      resolveMint({
        success: true,
        hash: '0xhash',
        computedColorIndex: { id: 1, source: 'weather' },
        computedElevation: { value: 10, source: 'api' },
      });
    });

    // confirmation 待ち中にウォレットが別チェーンへ（chainEpoch は進むが submitEpochRef は不変）
    (useAccount as jest.Mock).mockReturnValue({
      isConnected: true,
      address: '0xabc',
      chainId: 137,
    });
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    mockTxConfirmed = true;
    rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
    await act(async () => {});

    const insertCalls = mockDispatch.mock.calls.filter(
      (c) => (c[0] as { type?: string })?.type === 'nft/insert',
    );
    const mintConfirmedCalls = (tracker.track as jest.Mock).mock.calls.filter(
      (c) => c[0] === 'mint_confirmed',
    );
    expect(insertCalls).toHaveLength(1);
    expect(mintConfirmedCalls).toHaveLength(1);
    expect(screen.getByTestId('success-dialog')).not.toBeNull();
  });
});

describe('送信済み relay transaction の最終 outcome', () => {
  const successResult = {
    success: true,
    hash: '0xhash',
    computedColorIndex: { id: 1, source: 'weather' },
    computedElevation: { value: 10, source: 'api' },
  };

  const submitMint = async () => {
    executeMintMock.mockResolvedValue(successResult);
    const rendered = render(<ChainMintModal isOpen onClose={jest.fn()} />);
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
    const rendered = await submitMint();

    mockTransactionConfirmation = {
      originalHash: '0xhash',
      transactionHash: '0xreplacement',
    };
    rendered.rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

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

    rendered.rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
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
    const rendered = await submitMint();

    mockTransactionFailure = {
      originalHash: '0xhash',
      transactionHash: '0xhash',
      kind: 'reverted',
      message: 'The relay mint transaction reverted on-chain.',
    };
    rendered.rerender(<ChainMintModal isOpen onClose={jest.fn()} />);

    await waitFor(() => expect(screen.getByTestId('error-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('error-dialog')).toHaveAttribute(
      'data-message',
      'The relay mint transaction reverted on-chain.',
    );
    expect(
      mockDispatch.mock.calls.some((call) => (call[0] as { type?: string })?.type === 'nft/insert'),
    ).toBe(false);
    expect(
      (tracker.track as jest.Mock).mock.calls.some((call) => call[0] === 'mint_confirmed'),
    ).toBe(false);
    expect(screen.queryByTestId('success-dialog')).toBeNull();
  });

  it('別hashの遅延 outcome は現在のrelay mintへ一切作用しない', async () => {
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
    rendered.rerender(<ChainMintModal isOpen onClose={jest.fn()} />);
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
