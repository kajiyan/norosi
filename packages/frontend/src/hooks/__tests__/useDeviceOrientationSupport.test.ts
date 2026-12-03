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
  });

  it('returns true immediately on iOS Safari (requestPermission present), without waiting for deviceorientation events', async () => {
    // iOS Safari: DeviceOrientationEvent は存在、かつ requestPermission が関数。
    // この設定では iOS 13+ Safari として扱い、イベント発火を待たず true を返す。
    const iosStub =
      function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent & {
        requestPermission: jest.Mock;
      };
    iosStub.requestPermission = jest.fn();
    (
      window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
    ).DeviceOrientationEvent = iosStub;

    const { result } = renderHook(() => useDeviceOrientationSupport());

    // CRITICAL: deviceorientation を一切 dispatch しない。
    // それでも true になることを確認 (これが現バグの再発検知)。
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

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
