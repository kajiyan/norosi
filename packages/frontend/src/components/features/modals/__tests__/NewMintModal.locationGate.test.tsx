/**
 * NewMintModal × 実 Redux store + 実 sensorSlice + 実 MintDialogContent/LocationStatus の
 * 位置情報ゲート統合テスト。
 *
 * iOS Safari の OS レベル位置情報拒否 (getCurrentPosition が code 1 で即失敗) を
 * geolocation mock で再現し、以下を検証する:
 * - 拒否時: 本文を入力しても Light は無効のまま + 拒否理由と復旧手順が表示される
 * - Retry 成功後: 本文を保持したまま Light が有効になる（設定アプリ往復のアナログ）
 * - 取得中: Light は無効
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { useAccount } from 'wagmi';

// Controllable cutoff status (default 'ready'; lazy arrow avoids the jest.mock hoist TDZ).
let mockCutoffStatus = 'ready';
jest.mock('@/lib/slices/nftMapSlice', () => ({
  insertMintedTokenForSession: (t: unknown) => ({ type: 'nft/insert', payload: t }),
  selectSessionCutoffStatus: () => mockCutoffStatus,
}));
jest.mock('@/lib/slices/signalSlice', () => ({
  insertSignal: (s: unknown) => ({ type: 'signal/insert', payload: s }),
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
  useMapPreCapture: () => ({
    mapDataUrl: null,
    isCapturing: false,
    handleCaptured: jest.fn(),
    handleError: jest.fn(),
  }),
}));

const executeMintMock = jest.fn();
jest.mock('@/hooks', () => ({
  useMintingLogic: () => ({
    handleMint: executeMintMock,
    loadingStage: 'idle',
    txConfirmed: false,
  }),
  useSiweAuth: () => ({ isAuthenticated: false, authenticate: jest.fn() }),
  useEffectiveWeatherColorIndex: () => 1,
  useNorosiDialogAnimation: () => ({
    shouldMountNorosi: false,
    isNorosiVisible: false,
    isColorReady: false,
    gradientColors: [],
  }),
  useNorosiScrollAnimation: () => ({
    norosiRef: { current: null },
    isNorosi2DReady: false,
    hasInitialPosition: false,
    hasAnimated: false,
    setInitialPosition: jest.fn(),
    startAnimation: jest.fn(),
    reset: jest.fn(),
    handleNorosi2DReady: jest.fn(),
  }),
}));
// useTargetChainSwitch is imported directly (not via '@/hooks'); stub it so this
// test doesn't need a ToastProvider (the real hook calls useToast). This suite is
// disconnected (Light), so the switch guard never engages.
jest.mock('@/hooks/useTargetChainSwitch', () => ({
  useTargetChainSwitch: () => ({ onSwitchNetwork: jest.fn(), isSwitching: false }),
}));

jest.mock('@/components/features/Norosi2D/Norosi2D', () => ({ Norosi2D: () => null }));
jest.mock('@/components/features/mint-animation/RasterMapCapture', () => ({
  RasterMapCapture: () => null,
}));
jest.mock('@/components/features/MintSuccessDialog', () => ({
  MintSuccessDialog: () => null,
}));
jest.mock('@/components/features/MintErrorDialog', () => ({
  MintErrorDialog: () => null,
}));

import NewMintModal from '../NewMintModal';
import sensorReducer, { updateGpsPosition, setGpsError } from '@/lib/slices/sensorSlice';

type SuccessCallback = (position: GeolocationPosition) => void;
type ErrorCallback = (error: Pick<GeolocationPositionError, 'code' | 'message'>) => void;

const makeStore = () => configureStore({ reducer: { sensor: sensorReducer } });

const mockPosition = (): GeolocationPosition =>
  ({
    coords: {
      latitude: 35.0,
      longitude: 139.0,
      altitude: null,
      accuracy: 10,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: 1720000000000,
  }) as GeolocationPosition;

describe('NewMintModal 位置情報ゲート（実 store + 実 MintDialogContent + LocationStatus）', () => {
  let getCurrentPosition: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCutoffStatus = 'ready';
    getCurrentPosition = jest.fn();
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    // 未接続 → Light（一時投稿）導線
    (useAccount as jest.Mock).mockReturnValue({ isConnected: false, address: undefined });
  });

  afterEach(() => {
    delete (window.navigator as { geolocation?: unknown }).geolocation;
  });

  const denyOnce = () =>
    getCurrentPosition.mockImplementationOnce((_ok: SuccessCallback, onError: ErrorCallback) =>
      onError({ code: 1, message: 'User denied Geolocation' }),
    );

  const succeedOnce = () =>
    getCurrentPosition.mockImplementationOnce((onSuccess: SuccessCallback) =>
      onSuccess(mockPosition()),
    );

  const renderModal = (store: ReturnType<typeof makeStore>) =>
    render(
      <Provider store={store}>
        <NewMintModal isOpen onClose={jest.fn()} />
      </Provider>,
    );

  const getTextarea = () => {
    const el = document.querySelector('.genkouyoushi__textarea') as HTMLTextAreaElement;
    expect(el).not.toBeNull();
    return el;
  };

  // Genkouyoushi は onChange props ではなく native input イベント経由で本文を
  // 取り込むため、native setter で値を書いてから input を発火する（regression
  // テストと同じ流儀）
  const nativeValueSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )!.set!;
  const selStartSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'selectionStart',
  )!.set!;
  const selEndSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'selectionEnd',
  )!.set!;

  const typeText = (el: HTMLTextAreaElement, text: string) => {
    act(() => el.focus());
    act(() => {
      nativeValueSetter.call(el, text);
      selStartSetter.call(el, text.length);
      selEndSetter.call(el, text.length);
    });
    act(() => {
      fireEvent(el, new Event('input', { bubbles: true }));
    });
  };

  it('拒否時: 入力欄がオーバーレイでロックされ、拒否理由と復旧手順・Retry が表示される', async () => {
    denyOnce();
    const store = makeStore();
    renderModal(store);

    // モーダル open effect の fetchCurrentLocation が code 1 で即失敗。
    // jsdom は Apple vendor → ambiguous（Retry 先行 + 設定手順つき）
    await waitFor(() =>
      expect(screen.getByText("Location access wasn't granted.")).toBeInTheDocument(),
    );
    expect(screen.getByText(/If no prompt appears, check:/)).toBeInTheDocument();
    // jsdom の UA は iPhone ではないため macOS Safari の設定パスが出る
    expect(screen.getByText(/Safari > Settings > Websites > Location/)).toBeInTheDocument();
    expect(screen.getByTestId('location-retry')).toBeInTheDocument();
    // 低精度リトライが発行されていないこと（native 呼び出し 1 回）
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);

    // 位置情報が無いので入力欄は無効（オーバーレイでロック）→ Light も無効
    expect(getTextarea()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Light' })).toBeDisabled();
  });

  it('Retry 成功後: 入力欄が露出して入力でき、本文入力で Light が有効になる', async () => {
    denyOnce();
    const store = makeStore();
    renderModal(store);

    await waitFor(() => expect(screen.getByTestId('location-retry')).toBeInTheDocument());
    // 拒否中は入力欄がロックされ、まだ書けない
    expect(getTextarea()).toBeDisabled();

    // 設定を許可に変更した後 Retry → 位置確定でオーバーレイが消え入力可能に
    succeedOnce();
    fireEvent.click(screen.getByTestId('location-retry'));

    await waitFor(() =>
      expect(screen.getByTestId('location-status')).toHaveAttribute('data-ready', 'true'),
    );
    const textarea = getTextarea();
    expect(textarea).not.toBeDisabled();

    // 露出した入力欄に本文を入れると Light が有効化（自動送信はされない）
    typeText(textarea, 'こんにちは');
    expect(textarea.value).toBe('こんにちは');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Light' })).toBeEnabled());
    expect(executeMintMock).not.toHaveBeenCalled();
  });

  it('stg: cutoff error 中でも Light（一時 signal）投稿は無効化されない（on-chain のみゲート）', async () => {
    const OLD = process.env.NEXT_PUBLIC_CHAIN_ID;
    process.env.NEXT_PUBLIC_CHAIN_ID = '80002'; // cutoff enabled
    mockCutoffStatus = 'error';
    try {
      denyOnce();
      const store = makeStore();
      renderModal(store);
      await waitFor(() => expect(screen.getByTestId('location-retry')).toBeInTheDocument());
      succeedOnce();
      fireEvent.click(screen.getByTestId('location-retry'));
      await waitFor(() =>
        expect(screen.getByTestId('location-status')).toHaveAttribute('data-ready', 'true'),
      );
      typeText(getTextarea(), 'こんにちは');
      // Light は on-chain ではない（isConnected:false）ので、cutoff error でもゲートされない。
      await waitFor(() => expect(screen.getByRole('button', { name: 'Light' })).toBeEnabled());
    } finally {
      if (OLD === undefined) delete process.env.NEXT_PUBLIC_CHAIN_ID;
      else process.env.NEXT_PUBLIC_CHAIN_ID = OLD;
    }
  });

  it('一時失敗（timeout）後: stale 座標が残っていても入力欄はロック、Retry 成功で入力可能', async () => {
    const store = makeStore();
    // 過去の取得成功（移動前の座標）
    store.dispatch(
      updateGpsPosition({
        latitude: 34.7,
        longitude: 135.5,
        accuracy: 20,
        timestamp: 1710000000000,
        source: 'manual',
      }),
    );

    // モーダル open の再取得が timeout（高精度 code 3 → 低精度 code 3）
    getCurrentPosition.mockImplementation((_ok: SuccessCallback, onError: ErrorCallback) =>
      onError({ code: 3, message: 'Timeout expired' }),
    );
    renderModal(store);

    await waitFor(() =>
      expect(screen.getByText("Couldn't get your location.")).toBeInTheDocument(),
    );
    // stale 座標は地図用に保持されるが、入力欄はロックされ書けない
    expect(store.getState().sensor.gpsPosition).not.toBeNull();
    expect(getTextarea()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Light' })).toBeDisabled();

    // Retry 成功で現在地が確定すれば入力でき、本文入力で有効化
    getCurrentPosition.mockReset();
    succeedOnce();
    fireEvent.click(screen.getByTestId('location-retry'));
    await waitFor(() =>
      expect(screen.getByTestId('location-status')).toHaveAttribute('data-ready', 'true'),
    );
    typeText(getTextarea(), 'こんにちは');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Light' })).toBeEnabled());
  });

  it('timeout 後に AR の setGpsError / updateGpsPosition が挟まっても、入力欄はロックのまま', async () => {
    const store = makeStore();
    // 過去の取得成功（移動前の座標）
    store.dispatch(
      updateGpsPosition({
        latitude: 34.7,
        longitude: 135.5,
        accuracy: 20,
        timestamp: 1710000000000,
        source: 'manual',
      }),
    );

    // モーダル open の再取得が timeout（高精度 code 3 → 低精度 code 3）
    getCurrentPosition.mockImplementation((_ok: SuccessCallback, onError: ErrorCallback) =>
      onError({ code: 3, message: 'Timeout expired' }),
    );
    renderModal(store);
    await waitFor(() =>
      expect(screen.getByText("Couldn't get your location.")).toBeInTheDocument(),
    );
    expect(getTextarea()).toBeDisabled();

    // AR エンジンのエラー action（文字列）が割り込む — レビュー指摘の再現経路。
    // thunk 専有の locationFetchStatus は 'failed' のままなのでゲートは開かない
    act(() => {
      store.dispatch(setGpsError('Position unavailable'));
    });

    // オーバーレイ・入力ロック・Light 無効がすべて維持される
    expect(screen.getByTestId('location-status')).toHaveAttribute('data-ready', 'false');
    expect(getTextarea()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Light' })).toBeDisabled();

    // AR watchPosition の成功（updateGpsPosition）でもゲートは開かない
    act(() => {
      store.dispatch(
        updateGpsPosition({
          latitude: 35.01,
          longitude: 139.01,
          accuracy: 15,
          timestamp: Date.now(),
          source: 'auto',
        }),
      );
    });
    expect(screen.getByTestId('location-status')).toHaveAttribute('data-ready', 'false');
    expect(getTextarea()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Light' })).toBeDisabled();
  });

  it('取得中: 入力欄はロックされ Light は無効', async () => {
    // ネイティブ要求を未解決のまま保持
    getCurrentPosition.mockImplementationOnce(() => {});
    const store = makeStore();
    renderModal(store);

    await waitFor(() =>
      expect(screen.getByText('Getting current location...')).toBeInTheDocument(),
    );

    expect(getTextarea()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Light' })).toBeDisabled();
  });
});
