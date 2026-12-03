import { renderHook, waitFor, act } from '@testing-library/react';
import { useDeviceOrientationSupport } from '../useDeviceOrientationSupport';

/**
 * Issue #54 — iPhone (iOS 26.4.2) で ViewToggle が出ない deadlock の回帰防止。
 *
 * iOS 13+ Safari は DeviceOrientationEvent.requestPermission() を user gesture
 * 経由で granted されるまで `deviceorientation` イベントを発火しない。
 * hook が「イベント発火を待って timeout で false にする」設計だと、初回ロード
 * 時点では permission が無いため永久に false に固定され、ViewToggle が DOM
 * から消える → AR 切替不能 → permission 取得不能、というデッドロックになる。
 */
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const WINDOWS_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

/** A DeviceOrientationEvent that has requestPermission (iOS 13+, and Chrome everywhere). */
function installPermissionGatedEvent() {
  const stub =
    function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent & {
      requestPermission: jest.Mock;
    };
  stub.requestPermission = jest.fn();
  (
    window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
  ).DeviceOrientationEvent = stub;
}

describe('useDeviceOrientationSupport', () => {
  let originalDOE: typeof window.DeviceOrientationEvent | undefined;

  beforeEach(() => {
    originalDOE = (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
      .DeviceOrientationEvent;
  });

  afterEach(() => {
    if (originalDOE) {
      (
        window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
      ).DeviceOrientationEvent = originalDOE;
    } else {
      delete (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
        .DeviceOrientationEvent;
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
  });

  it('returns true immediately on iOS Safari (requestPermission present), without waiting for deviceorientation events', async () => {
    // iOS Safari: DeviceOrientationEvent は存在、かつ requestPermission が関数。
    // この設定では iOS 13+ Safari として扱い、イベント発火を待たず true を返す。
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_UA);
    installPermissionGatedEvent();

    const { result } = renderHook(() => useDeviceOrientationSupport());

    // CRITICAL: deviceorientation を一切 dispatch しない。
    // それでも true になることを確認 (これが現バグの再発検知)。
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it('returns true at once for iPadOS presenting a desktop UA (multi-touch, no "iPad" in the UA)', async () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(DESKTOP_CHROME_UA);
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    installPermissionGatedEvent();

    const { result } = renderHook(() => useDeviceOrientationSupport());

    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it('returns true at once for a touch convertible with a desktop UA (no events before the permission)', async () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_CHROME_UA);
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 10, configurable: true });
    installPermissionGatedEvent();

    const { result } = renderHook(() => useDeviceOrientationSupport());

    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it.each([0, 1])(
    'hides AR on a desktop (maxTouchPoints %i: none, or a pen digitizer) whose browser has requestPermission but no sensor',
    (maxTouchPoints) => {
      jest.useFakeTimers();
      jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(DESKTOP_CHROME_UA);
      Object.defineProperty(navigator, 'maxTouchPoints', {
        value: maxTouchPoints,
        configurable: true,
      });
      installPermissionGatedEvent();

      const { result } = renderHook(() => useDeviceOrientationSupport());
      // Desktop Chrome without a sensor reports nulls, if anything.
      act(() => {
        const event = new Event('deviceorientation') as DeviceOrientationEvent;
        Object.assign(event, { alpha: null, beta: null, gamma: null });
        window.dispatchEvent(event);
      });
      expect(result.current).toBeNull();

      act(() => {
        jest.advanceTimersByTime(2100);
      });
      expect(result.current).toBe(false);
    },
  );

  it('returns true when deviceorientation events with valid alpha/beta/gamma fire (non-iOS sensor path)', async () => {
    // Android/desktop with sensor: requestPermission は未定義、イベントは発火する。
    const stub =
      function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent;
    (
      window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
    ).DeviceOrientationEvent = stub;

    const { result } = renderHook(() => useDeviceOrientationSupport());

    // listener が register された後でイベント発火
    await act(async () => {
      const event = new Event('deviceorientation') as DeviceOrientationEvent;
      Object.assign(event, { alpha: 10, beta: 20, gamma: 30 });
      window.dispatchEvent(event);
    });

    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it('returns false after timeout when no deviceorientation events fire (desktop without sensor)', async () => {
    jest.useFakeTimers();
    // requestPermission 未定義 + イベント未発火
    const stub =
      function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent;
    (
      window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
    ).DeviceOrientationEvent = stub;

    const { result } = renderHook(() => useDeviceOrientationSupport());

    // 2.1s 進めて timeout 経過させる (新実装は 2s)
    act(() => {
      jest.advanceTimersByTime(2100);
    });

    expect(result.current).toBe(false);
  });

  it('returns false when DeviceOrientationEvent is not available at all', () => {
    delete (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
      .DeviceOrientationEvent;

    const { result } = renderHook(() => useDeviceOrientationSupport());

    expect(result.current).toBe(false);
  });
});
