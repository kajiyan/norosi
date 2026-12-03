/**
 * NewMintModal × 実物 MintDialogContent + Genkouyoushi の統合テスト（レビュー要求）。
 *
 * 検証の核: handleSubmit の setIsPreparingSubmit(true) による再レンダー
 * （textarea が disabled になり Genkouyoushi 全体が再レンダーされる）を挟んでも、
 * 変換中に開始した prepareSubmit() が解決して executeMint が 1 回だけ呼ばれること。
 * ハンドル同一性比較 + 毎レンダー再生成の組み合わせ（レビュー指摘の回帰）は
 * この構成でのみ検出できる（stub はハンドルを固定してしまうため）。
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { getChainId } from '@/lib/chain/chainUtils';

/* eslint-disable no-var */
var mockReduxState: { gps: { latitude: number; longitude: number } | null };
/* eslint-enable no-var */

jest.mock('react-redux', () => ({
  useSelector: (sel: (s: unknown) => unknown) => sel(mockReduxState),
}));
jest.mock('@/lib/hooks', () => ({ useAppDispatch: () => jest.fn() }));
jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (s: { gps: unknown }) => s.gps,
  selectLocationFetchStatus: () => 'succeeded',
  // 実 MintDialogContent が LocationStatus を描画するため（GPS は mock 済で ready）
  selectLocationUiStatus: () => 'ready',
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
const authenticateMock = jest.fn();
jest.mock('@/hooks', () => ({
  useMintingLogic: () => ({
    handleMint: executeMintMock,
    loadingStage: 'idle',
    txConfirmed: false,
  }),
  useSiweAuth: () => ({ isAuthenticated: true, authenticate: authenticateMock }),
  // 実物 MintDialogContent / RelayMintDialogContent が import する animation hooks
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
// test doesn't need a ToastProvider (the real hook calls useToast).
jest.mock('@/hooks/useTargetChainSwitch', () => ({
  useTargetChainSwitch: () => ({ onSwitchNetwork: jest.fn(), isSwitching: false }),
}));

// Paper.js を引き込む Norosi2D は描画不要（shouldMountNorosi=false だが dynamic の解決先を軽くする）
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
import { clearPlatformCache } from '@/components/features/Genkouyoushi/utils/platformDetection';

// ---- iOS 環境 + rAF 手動キュー + native IME 模擬（Genkouyoushi テストと同じ流儀）----

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

const mockNavigator = () => {
  Object.defineProperty(window.navigator, 'userAgent', { value: IPHONE_UA, configurable: true });
  Object.defineProperty(window.navigator, 'platform', { value: 'iPhone', configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 5, configurable: true });
};

let rafQueue: Map<number, FrameRequestCallback>;
let rafSeq = 0;
const origRaf = window.requestAnimationFrame;
const origCaf = window.cancelAnimationFrame;

const installRaf = () => {
  rafQueue = new Map();
  rafSeq = 0;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.set(++rafSeq, cb);
    return rafSeq;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => {
    rafQueue.delete(id);
  }) as typeof window.cancelAnimationFrame;
};

const flushFrame = () => {
  act(() => {
    const cbs = [...rafQueue.values()];
    rafQueue.clear();
    cbs.forEach((cb) => cb(0));
  });
};

const settle = () => {
  flushFrame();
  flushFrame();
};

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

const simulateNative = (el: HTMLTextAreaElement, value: string, sel: number) => {
  nativeValueSetter.call(el, value);
  selStartSetter.call(el, sel);
  selEndSetter.call(el, sel);
};

const fireIC = (el: HTMLTextAreaElement, data: string) => {
  act(() => {
    const ev = new InputEvent('input', { bubbles: true, data });
    Object.defineProperty(ev, 'inputType', { value: 'insertCompositionText' });
    Object.defineProperty(ev, 'isComposing', { value: true });
    fireEvent(el, ev);
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  clearPlatformCache();
  mockNavigator();
  installRaf();
  mockReduxState = { gps: { latitude: 35.0, longitude: 139.0 } };
  executeMintMock.mockResolvedValue({ success: true, hash: '0xhash' });
  (useAccount as jest.Mock).mockReturnValue({
    isConnected: true,
    address: '0xabc',
    chainId: getChainId(),
  });
});

afterEach(() => {
  window.requestAnimationFrame = origRaf;
  window.cancelAnimationFrame = origCaf;
  clearPlatformCache();
});

describe('NewMintModal × 実物 Genkouyoushi（handle 再生成回帰の統合検証）', () => {
  it('変換中に Mint をタップ → isPreparingSubmit の再レンダーを跨いで prepareSubmit が解決し、executeMint が 1 回呼ばれる', async () => {
    render(<NewMintModal isOpen onClose={jest.fn()} />);

    // 実物 Genkouyoushi の textarea（Radix Dialog は portal 配下）
    const el = document.querySelector('.genkouyoushi__textarea') as HTMLTextAreaElement;
    expect(el).not.toBeNull();
    act(() => el.focus());

    // 空欄から最初の語を変換中（marked text）— hasDraftText で Mint が有効化される
    act(() => {
      fireEvent(el, new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    });
    act(() => simulateNative(el, 'こんにちは', 5));
    fireIC(el, 'こんにちは');

    const mintButton = screen.getByRole('button', { name: 'Mint' });
    await waitFor(() => expect(mintButton).toBeEnabled());

    // タップ → setIsPreparingSubmit(true) → textarea disabled の再レンダー
    // （旧実装はここでハンドルが再生成され、await 後の同一性比較で送信が中止された）
    act(() => {
      fireEvent.click(mintButton);
    });

    // prepareSubmit: composing → blur 誘発 → 終了標識 → 静穏 reconcile で resolve
    settle();

    await waitFor(() => expect(executeMintMock).toHaveBeenCalledTimes(1));
    expect(executeMintMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'こんにちは', latitude: 35.0, longitude: 139.0 }),
      expect.anything(),
      expect.any(Function), // isStillValid（送信コンテキスト検証コールバック）
    );
  });
});
