/**
 * LocationStatus コンポーネントのテスト
 *
 * Light/Mint ダイアログ内の位置情報ステータス行。各 UI 状態の文言・Retry の
 * 有無・a11y 属性・Retry が fetchCurrentLocation を再 dispatch することを検証。
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import sensorReducer, { updateGpsPosition } from '@/lib/slices/sensorSlice';
import { LocationStatus } from '../LocationStatus';

type SensorStore = ReturnType<typeof makeStore>;

const makeStore = () => configureStore({ reducer: { sensor: sensorReducer } });

const applyRejected = (store: SensorStore, kind: string) => {
  store.dispatch({
    type: 'sensor/fetchCurrentLocation/rejected',
    payload: { kind, message: kind },
    error: { message: kind },
    meta: { requestId: 'r1', arg: undefined, requestStatus: 'rejected' },
  } as never);
};

const applyPending = (store: SensorStore) => {
  store.dispatch({
    type: 'sensor/fetchCurrentLocation/pending',
    meta: { requestId: 'r1', arg: undefined, requestStatus: 'pending' },
  } as never);
};

const applyFulfilled = (store: SensorStore) => {
  store.dispatch({
    type: 'sensor/fetchCurrentLocation/fulfilled',
    payload: { latitude: 35, longitude: 139, accuracy: 10, timestamp: 1720000000000 },
    meta: { requestId: 'r1', arg: undefined, requestStatus: 'fulfilled' },
  } as never);
};

const renderWithStore = (store: SensorStore) =>
  render(
    <Provider store={store}>
      <LocationStatus />
    </Provider>,
  );

/** The single persistent live-region node (present in every state). */
const liveRegion = () => screen.getByTestId('location-status');

describe('LocationStatus', () => {
  let getCurrentPosition: jest.Mock;

  beforeEach(() => {
    getCurrentPosition = jest.fn();
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
  });

  afterEach(() => {
    delete (window.navigator as { geolocation?: unknown }).geolocation;
  });

  it('requesting: 取得中の文言を表示し（data-ready=false）Retry は出さない', () => {
    const store = makeStore();
    applyPending(store);
    renderWithStore(store);

    expect(liveRegion()).toHaveAttribute('data-ready', 'false');
    expect(screen.getByText('Getting current location...')).toBeInTheDocument();
    expect(screen.queryByTestId('location-retry')).not.toBeInTheDocument();
  });

  it('ready: 可視オーバーレイは消え（sr-only）、同ノードの live region が成功を通知する', () => {
    const store = makeStore();
    applyFulfilled(store);
    renderWithStore(store);

    const node = liveRegion();
    // 可視オーバーレイ（枠・Retry）は消え、露出したアクティブな入力欄が確認表示を兼ねる
    expect(node).toHaveAttribute('data-ready', 'true');
    expect(node).toHaveClass('sr-only');
    expect(screen.queryByTestId('location-retry')).not.toBeInTheDocument();

    // 支援技術向け: 同ノードが live region として残り、成功を読み上げる
    expect(node).toHaveTextContent('Current location ready');
    expect(node).toHaveAttribute('role', 'status');
    expect(node).toHaveAttribute('aria-live', 'polite');
    expect(node).toHaveAttribute('id', 'mint-location-status');
  });

  it('pending → ready でも live region は同一 DOM ノードのまま内容だけ更新される（WCAG ARIA22）', () => {
    const store = makeStore();
    applyPending(store);
    renderWithStore(store);

    const before = liveRegion();
    expect(before).toHaveAttribute('data-ready', 'false');
    expect(before).toHaveTextContent('Getting current location...');

    act(() => applyFulfilled(store));

    const after = liveRegion();
    // 別ノードへの置換ではなく、同一ノードの内容更新であること
    expect(after).toBe(before);
    expect(after).toHaveAttribute('data-ready', 'true');
    expect(after).toHaveTextContent('Current location ready');
  });

  it('AR 由来の座標だけ（updateGpsPosition のみ）では ready にならずオーバーレイを維持する', () => {
    const store = makeStore();
    store.dispatch(
      updateGpsPosition({ latitude: 35, longitude: 139, accuracy: 10, timestamp: Date.now() }),
    );
    renderWithStore(store);

    expect(liveRegion()).toHaveAttribute('data-ready', 'false');
    expect(screen.getByText('Getting current location...')).toBeInTheDocument();
  });

  // 表示用プラットフォーム判定（utils/locationGuidance）のための UA モック。
  // jsdom 既定は vendor='Apple Computer, Inc.' / UA に iPhone なし → macos-safari
  const setNavigatorIdentity = (props: { vendor?: string; userAgent?: string }) => {
    if (props.vendor !== undefined) {
      Object.defineProperty(window.navigator, 'vendor', {
        configurable: true,
        value: props.vendor,
      });
    }
    if (props.userAgent !== undefined) {
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        value: props.userAgent,
      });
    }
  };
  const JSDOM_UA = window.navigator.userAgent;
  const resetNavigatorIdentity = () =>
    setNavigatorIdentity({ vendor: 'Apple Computer, Inc.', userAgent: JSDOM_UA });

  it('permission-denied（確定ブロック）: ブロック文言 + サイト設定案内 + Retry を表示する', () => {
    const store = makeStore();
    applyRejected(store, 'permission-denied');
    renderWithStore(store);

    expect(screen.getByText('Location access is blocked for this site.')).toBeInTheDocument();
    expect(screen.getByText(/site settings \(the icon next to the/)).toBeInTheDocument();
    expect(screen.queryByText(/Safari Websites/)).not.toBeInTheDocument();
    expect(screen.getByTestId('location-retry')).toBeInTheDocument();
  });

  it('permission-retryable: 断定しない文言で Retry → Allow を誘導し、プロンプトが出ない場合の設定フォールバックも示す', () => {
    const store = makeStore();
    applyRejected(store, 'permission-retryable');
    renderWithStore(store);

    expect(screen.getByText("Location access wasn't granted.")).toBeInTheDocument();
    expect(
      screen.getByText(/Tap Retry, then choose Allow if the prompt appears\./),
    ).toBeInTheDocument();
    // 'prompt' は再プロンプトを保証しない（quiet UI embargo）→ 設定への導線が必須
    expect(
      screen.getByText(/If no prompt appears, enable location for this site/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Safari Websites/)).not.toBeInTheDocument();
    expect(screen.getByTestId('location-retry')).toBeInTheDocument();
  });

  describe('permission-ambiguous: Retry 先行 + 環境別の設定手順', () => {
    afterEach(resetNavigatorIdentity);

    const IOS_SAFARI_UA =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
    const IOS_CHROME_UA =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1';

    const renderAmbiguous = () => {
      const store = makeStore();
      applyRejected(store, 'permission-ambiguous');
      renderWithStore(store);
    };

    it('iOS Safari: Page menu（iOS 26 呼称）と Safari Websites の両パスを表示する', () => {
      setNavigatorIdentity({ vendor: 'Apple Computer, Inc.', userAgent: IOS_SAFARI_UA });
      renderAmbiguous();

      expect(screen.getByText("Location access wasn't granted.")).toBeInTheDocument();
      expect(
        screen.getByText(/Tap Retry and choose Allow\. If no prompt appears/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Page menu > More > Website Settings > Location > Allow/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /Settings > Privacy & Security > Location Services > Safari Websites > While Using the App/,
        ),
      ).toBeInTheDocument();
      expect(screen.getByTestId('location-retry')).toBeInTheDocument();
    });

    it('iOS の他ブラウザ (CriOS): ブラウザ内サイト権限 + OS 設定の2段階を案内する（Safari Websites は出さない）', () => {
      setNavigatorIdentity({ vendor: 'Google Inc.', userAgent: IOS_CHROME_UA });
      renderAmbiguous();

      // ambiguous はサイト単位拒否も含むため、ブラウザ内の権限確認が先
      expect(
        screen.getByText(/check this site's location permission in your browser settings/),
      ).toBeInTheDocument();
      expect(screen.getByText(/Location Services > your browser app/)).toBeInTheDocument();
      expect(screen.queryByText(/Safari Websites/)).not.toBeInTheDocument();
    });

    it('macOS Safari (jsdom 既定): Safari > Settings > Websites を案内する', () => {
      renderAmbiguous();

      expect(screen.getByText(/Safari > Settings > Websites > Location/)).toBeInTheDocument();
      expect(screen.queryByText(/Safari Websites > While Using the App/)).not.toBeInTheDocument();
    });

    it('その他環境: 汎用のブラウザ設定案内を表示する', () => {
      setNavigatorIdentity({ vendor: 'Google Inc.' });
      renderAmbiguous();

      expect(screen.getByText(/site settings next to the address bar/)).toBeInTheDocument();
    });
  });

  it('timeout/unavailable: 取得失敗の文言と Retry を表示する（復旧手順は出さない）', () => {
    for (const kind of ['timeout', 'position-unavailable', 'unknown']) {
      const store = makeStore();
      applyRejected(store, kind);
      const { unmount } = renderWithStore(store);

      expect(screen.getByText("Couldn't get your location.")).toBeInTheDocument();
      expect(screen.getByTestId('location-retry')).toBeInTheDocument();
      expect(screen.queryByText(/Safari Websites/)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('unsupported: 非対応の文言を表示し Retry は出さない', () => {
    const store = makeStore();
    applyRejected(store, 'unsupported');
    renderWithStore(store);

    expect(screen.getByText("Your browser doesn't support location.")).toBeInTheDocument();
    expect(screen.queryByTestId('location-retry')).not.toBeInTheDocument();
  });

  it('a11y: role="status" / aria-live="polite" / 安定した id を持つ', () => {
    const store = makeStore();
    applyRejected(store, 'permission-denied');
    renderWithStore(store);

    const status = screen.getByTestId('location-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(status).toHaveAttribute('id', 'mint-location-status');
  });

  it('Retry クリックで fetchCurrentLocation が再 dispatch され requesting に遷移する', () => {
    const store = makeStore();
    applyRejected(store, 'permission-denied');
    renderWithStore(store);

    // ネイティブ要求は未解決のまま → requesting 表示を検証
    getCurrentPosition.mockImplementationOnce(() => {});
    fireEvent.click(screen.getByTestId('location-retry'));

    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Getting current location...')).toBeInTheDocument();
  });
});
