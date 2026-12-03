/**
 * fetchCurrentLocation thunk のテスト
 *
 * iOS Safari の OS レベル位置情報拒否 (code 1) では低精度リトライも
 * dev fallback も行わず即 reject し、保持座標をクリアすることを検証する。
 * jsdom には navigator.geolocation が無いため各テストで defineProperty する
 * （jest.setup.js の方針どおり sensor mock はテストファイル内に置く）。
 */
import { configureStore } from '@reduxjs/toolkit';
import sensorReducer, {
  fetchCurrentLocation,
  updateGpsPosition,
  type GpsPosition,
} from '../sensorSlice';

type SuccessCallback = (position: GeolocationPosition) => void;
type ErrorCallback = (error: Pick<GeolocationPositionError, 'code' | 'message'>) => void;

const makeStore = () =>
  configureStore({
    reducer: { sensor: sensorReducer },
  });

const mockPosition = (lat = 35.0, lng = 139.0): GeolocationPosition =>
  ({
    coords: {
      latitude: lat,
      longitude: lng,
      altitude: null,
      accuracy: 10,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: 1720000000000,
  }) as GeolocationPosition;

const geoError = (code: number) => ({ code, message: `geolocation error code ${code}` });

const stalePosition: GpsPosition = {
  latitude: 34.7,
  longitude: 135.5,
  accuracy: 20,
  timestamp: 1710000000000,
  source: 'manual',
};

describe('fetchCurrentLocation thunk', () => {
  let getCurrentPosition: jest.Mock;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    getCurrentPosition = jest.fn();
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    delete (window.navigator as { geolocation?: unknown }).geolocation;
    warnSpy.mockRestore();
  });

  const succeedOnce = (lat?: number, lng?: number) =>
    getCurrentPosition.mockImplementationOnce((onSuccess: SuccessCallback) =>
      onSuccess(mockPosition(lat, lng)),
    );

  const failOnce = (code: number) =>
    getCurrentPosition.mockImplementationOnce(
      (_onSuccess: SuccessCallback, onError: ErrorCallback) => onError(geoError(code)),
    );

  it('高精度成功時はネイティブ API 呼び出し 1 回で position を保存する', async () => {
    const store = makeStore();
    succeedOnce(35.6789, 139.1234);

    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.fulfilled.match(result)).toBe(true);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0][2]).toMatchObject({ enableHighAccuracy: true });

    const state = store.getState().sensor;
    expect(state.gpsPosition).toMatchObject({
      latitude: 35.6789,
      longitude: 139.1234,
      source: 'manual',
    });
    expect(state.gpsError).toBeNull();
    expect(state.gpsErrorKind).toBeNull();
    expect(state.isFetchingLocation).toBe(false);
    expect(state.locationFetchStatus).toBe('succeeded');
  });

  it('code 1 (PERMISSION_DENIED) では低精度リトライせず即 reject する', async () => {
    const store = makeStore();
    failOnce(1);

    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.rejected.match(result)).toBe(true);
    // 低精度への 2 回目の getCurrentPosition が発行されないこと
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    // リトライ警告も出ないこと
    expect(warnSpy).not.toHaveBeenCalled();

    const state = store.getState().sensor;
    // jsdom は Apple vendor → Permissions API による補強を行わず ambiguous
    expect(state.gpsErrorKind).toBe('permission-ambiguous');
    expect(state.gpsError).toContain("Location access wasn't granted");
    expect(state.locationFetchStatus).toBe('failed');
  });

  it('code 1 では事前に保持していた gpsPosition をクリアする', async () => {
    const store = makeStore();
    store.dispatch(updateGpsPosition(stalePosition));
    expect(store.getState().sensor.gpsPosition).not.toBeNull();

    failOnce(1);
    await store.dispatch(fetchCurrentLocation());

    expect(store.getState().sensor.gpsPosition).toBeNull();
  });

  it('code 3 (TIMEOUT) では低精度フォールバックを一度だけ実行し、成功すれば position を保存する', async () => {
    const store = makeStore();
    failOnce(3);
    succeedOnce(35.1, 139.2);

    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.fulfilled.match(result)).toBe(true);
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    expect(getCurrentPosition.mock.calls[1][2]).toMatchObject({ enableHighAccuracy: false });
    expect(store.getState().sensor.gpsPosition).toMatchObject({ latitude: 35.1 });
  });

  it('code 2 が 2 回続くと position-unavailable で reject し、stale position は保持する', async () => {
    const store = makeStore();
    store.dispatch(updateGpsPosition(stalePosition));

    failOnce(2);
    failOnce(2);
    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.rejected.match(result)).toBe(true);
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);

    const state = store.getState().sensor;
    expect(state.gpsErrorKind).toBe('position-unavailable');
    // timeout/unavailable では既存座標を保持（拒否とは異なる）
    expect(state.gpsPosition).toMatchObject({ latitude: stalePosition.latitude });
  });

  it('低精度側で code 1 が返っても permission 系として reject し position をクリアする', async () => {
    const store = makeStore();
    store.dispatch(updateGpsPosition(stalePosition));

    failOnce(2);
    failOnce(1);
    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.rejected.match(result)).toBe(true);
    expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');
    expect(store.getState().sensor.gpsPosition).toBeNull();
  });

  it('navigator.geolocation が無い場合は unsupported で reject する（ネイティブ呼び出し 0 回）', async () => {
    const store = makeStore();
    delete (window.navigator as { geolocation?: unknown }).geolocation;

    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.rejected.match(result)).toBe(true);
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(store.getState().sensor.gpsErrorKind).toBe('unsupported');
  });

  it('並行 dispatch してもネイティブ位置要求は 1 回に集約される（single-flight）', async () => {
    const store = makeStore();
    let resolveFirst: SuccessCallback | undefined;
    getCurrentPosition.mockImplementationOnce((onSuccess: SuccessCallback) => {
      resolveFirst = onSuccess;
    });

    const first = store.dispatch(fetchCurrentLocation());
    const second = store.dispatch(fetchCurrentLocation());

    // 2 本目は condition により中断され、ネイティブ要求は 1 回のみ
    const secondResult = await second;
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(secondResult.meta.requestStatus).toBe('rejected');
    expect((secondResult as { meta: { condition?: boolean } }).meta.condition).toBe(true);

    resolveFirst?.(mockPosition());
    const firstResult = await first;
    expect(fetchCurrentLocation.fulfilled.match(firstResult)).toBe(true);
    expect(store.getState().sensor.gpsPosition).not.toBeNull();
  });

  it('取得完了後は再 dispatch できる（single-flight は進行中のみブロック）', async () => {
    const store = makeStore();
    succeedOnce();
    await store.dispatch(fetchCurrentLocation());

    succeedOnce(36.0, 140.0);
    const result = await store.dispatch(fetchCurrentLocation());

    expect(fetchCurrentLocation.fulfilled.match(result)).toBe(true);
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    expect(store.getState().sensor.gpsPosition).toMatchObject({ latitude: 36.0 });
  });

  describe('code 1 の denied/retryable/ambiguous 分類（Permissions API による補強）', () => {
    // jsdom は vendor='Apple Computer, Inc.'（= Apple 扱い）なので、
    // 非 Apple ブラウザの検証では vendor を明示的に上書きする
    const setVendor = (vendor: string) =>
      Object.defineProperty(window.navigator, 'vendor', { configurable: true, value: vendor });

    const setPermissionsQuery = (state: string) =>
      Object.defineProperty(window.navigator, 'permissions', {
        configurable: true,
        value: { query: jest.fn().mockResolvedValue({ state }) },
      });

    afterEach(() => {
      setVendor('Apple Computer, Inc.');
      delete (window.navigator as { permissions?: unknown }).permissions;
    });

    it("非 Apple + query が 'prompt' → permission-retryable（Retry 優先・再表示は保証されない）", async () => {
      setVendor('Google Inc.');
      setPermissionsQuery('prompt');
      const store = makeStore();
      failOnce(1);

      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsErrorKind).toBe('permission-retryable');
      expect(store.getState().sensor.locationFetchStatus).toBe('failed');
    });

    it("非 Apple + query が 'denied' → permission-denied（確定ブロック）で position もクリアする", async () => {
      setVendor('Google Inc.');
      setPermissionsQuery('denied');
      const store = makeStore();
      store.dispatch(updateGpsPosition(stalePosition));
      failOnce(1);

      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsErrorKind).toBe('permission-denied');
      expect(store.getState().sensor.gpsPosition).toBeNull();
    });

    it("Apple 系では query が 'prompt' でも補強せず permission-ambiguous（Safari の query は拒否でも prompt を返すため）", async () => {
      setVendor('Apple Computer, Inc.');
      setPermissionsQuery('prompt');
      const store = makeStore();
      failOnce(1);

      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');
    });

    it('Permissions API が無い場合は permission-ambiguous（判別不能）', async () => {
      setVendor('Google Inc.');
      // permissions を定義しない
      const store = makeStore();
      failOnce(1);

      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');
    });

    it('retryable は一時状態（再表示は保証されない）として stale position を保持しつつ、送信ゲートは開かない', async () => {
      // 確定ブロックと違い座標は保持（timeout と同じ扱い、地図マーカー用）。
      // 送信可否は locationFetchStatus === 'succeeded' が守る
      setVendor('Google Inc.');
      setPermissionsQuery('prompt');
      const store = makeStore();
      store.dispatch(updateGpsPosition(stalePosition));

      failOnce(1);
      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsPosition).toMatchObject({
        latitude: stalePosition.latitude,
      });
      expect(store.getState().sensor.locationFetchStatus).toBe('failed');
      expect(store.getState().sensor.gpsErrorKind).toBe('permission-retryable');
    });

    it('ambiguous は本当の拒否かもしれないため position をクリアする', async () => {
      // Apple 系（jsdom 既定）+ code 1 → ambiguous。iOS OS レベル拒否を含む
      // ため保持座標は拒否と同じ扱いでクリアする
      const store = makeStore();
      store.dispatch(updateGpsPosition(stalePosition));

      failOnce(1);
      await store.dispatch(fetchCurrentLocation());

      expect(store.getState().sensor.gpsPosition).toBeNull();
      expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');
    });
  });

  describe('development の Tokyo fallback', () => {
    let restoreNodeEnv: jest.ReplaceProperty<string | undefined> | undefined;

    afterEach(() => {
      restoreNodeEnv?.restore();
      restoreNodeEnv = undefined;
    });

    it('code 3 が 2 回続いた場合のみ Tokyo fallback で fulfilled になる', async () => {
      restoreNodeEnv = jest.replaceProperty(
        process.env as { NODE_ENV?: string },
        'NODE_ENV',
        'development',
      );
      const store = makeStore();
      failOnce(3);
      failOnce(3);

      const result = await store.dispatch(fetchCurrentLocation());

      expect(fetchCurrentLocation.fulfilled.match(result)).toBe(true);
      expect(store.getState().sensor.gpsPosition).toMatchObject({ latitude: 35.681236 });
    });

    it('code 1 では development でも fallback せず reject する', async () => {
      restoreNodeEnv = jest.replaceProperty(
        process.env as { NODE_ENV?: string },
        'NODE_ENV',
        'development',
      );
      const store = makeStore();
      failOnce(1);

      const result = await store.dispatch(fetchCurrentLocation());

      expect(fetchCurrentLocation.rejected.match(result)).toBe(true);
      expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');
      expect(store.getState().sensor.gpsPosition).toBeNull();
    });
  });

  it('pending で前回の gpsError / gpsErrorKind をクリアする', async () => {
    const store = makeStore();
    failOnce(1);
    await store.dispatch(fetchCurrentLocation());
    expect(store.getState().sensor.gpsErrorKind).toBe('permission-ambiguous');

    // 次の取得開始（未解決のまま）で error がクリアされること
    getCurrentPosition.mockImplementationOnce(() => {});
    store.dispatch(fetchCurrentLocation());

    const state = store.getState().sensor;
    expect(state.isFetchingLocation).toBe(true);
    expect(state.locationFetchStatus).toBe('pending');
    expect(state.gpsError).toBeNull();
    expect(state.gpsErrorKind).toBeNull();
  });
});
