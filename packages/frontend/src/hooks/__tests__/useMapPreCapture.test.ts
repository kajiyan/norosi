/**
 * useMapPreCapture × キャプチャ座標の凍結と鮮度判定（15巡目レビュー修正）。
 *
 * 事前キャプチャは「取得時座標」を持たないと、A で取得した地図を B で送信した
 * mint に添付してしまう（地図中心 A / 煙・空 B の不整合）。capturePosition の
 * 凍結と isMapCaptureFresh の距離判定を検証する。
 */
import { renderHook, act } from '@testing-library/react';
import {
  useMapPreCapture,
  isMapCaptureFresh,
  MAP_CAPTURE_MAX_DRIFT_METERS,
} from '../useMapPreCapture';

describe('isMapCaptureFresh', () => {
  const A = { latitude: 35.6789, longitude: 139.1234 };

  it('キャプチャ座標が null なら常に stale', () => {
    expect(isMapCaptureFresh(null, A)).toBe(false);
  });

  it('同一座標・GPS ジッタ範囲内（~11m）は fresh', () => {
    expect(isMapCaptureFresh(A, A)).toBe(true);
    expect(isMapCaptureFresh(A, { latitude: 35.679, longitude: 139.1234 })).toBe(true);
  });

  it(`しきい値（${MAP_CAPTURE_MAX_DRIFT_METERS}m）超の移動は stale`, () => {
    // 緯度 0.0007° ≈ 78m
    expect(isMapCaptureFresh(A, { latitude: 35.6796, longitude: 139.1234 })).toBe(false);
  });
});

describe('useMapPreCapture（capturePosition の凍結）', () => {
  const A = { latitude: 35.0, longitude: 139.0 };
  const B = { latitude: 36.0, longitude: 139.0 };

  it('キャプチャ座標は開始時に凍結され、キャプチャ中に GPS が移動しても変わらない', () => {
    const { result, rerender } = renderHook(({ open, gps }) => useMapPreCapture(open, gps), {
      initialProps: { open: true, gps: A as { latitude: number; longitude: number } | null },
    });
    expect(result.current.isCapturing).toBe(true);
    expect(result.current.capturePosition).toEqual(A);

    rerender({ open: true, gps: B }); // キャプチャ中に移動
    expect(result.current.capturePosition).toEqual(A); // 凍結のまま

    act(() => result.current.handleCaptured('data:MAP_A'));
    expect(result.current.mapDataUrl).toBe('data:MAP_A');
    expect(result.current.capturePosition).toEqual(A); // 画像と座標が対で残る
  });

  it('close でデータ・座標ともリセットされる', () => {
    const { result, rerender } = renderHook(({ open, gps }) => useMapPreCapture(open, gps), {
      initialProps: { open: true, gps: A as { latitude: number; longitude: number } | null },
    });
    act(() => result.current.handleCaptured('data:MAP_A'));
    rerender({ open: false, gps: A });
    expect(result.current.mapDataUrl).toBeNull();
    expect(result.current.capturePosition).toBeNull();
  });

  it('キャプチャ失敗後は即座に再試行し、その時点の現在地で座標を再凍結する', () => {
    const { result } = renderHook(({ open, gps }) => useMapPreCapture(open, gps), {
      initialProps: { open: true, gps: A as { latitude: number; longitude: number } | null },
    });
    act(() => result.current.handleError());
    // handleError の state 変化で effect が即再発火（mapDataUrl null && !isCapturing）
    expect(result.current.isCapturing).toBe(true);
    expect(result.current.capturePosition).toEqual(A); // 再試行時点の GPS で再凍結
  });
});
