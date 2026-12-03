import { useState, useEffect } from 'react';
import { haversineDistance } from '@/utils/gpsUtils';

interface GpsPosition {
  latitude: number;
  longitude: number;
}

/**
 * 事前キャプチャ地図を「送信座標の地図」として使ってよい最大乖離（メートル）。
 * GPS ジッタ（通常 10〜20m）は許容し、入力中の実移動（zoom 16 のキャプチャでは
 * 中心ズレとして視認される）は弾く。超過時は stale な画像を渡さず、
 * MintAnimationScene が送信座標で自前キャプチャにフォールバックする。
 */
export const MAP_CAPTURE_MAX_DRIFT_METERS = 50;

/** 事前キャプチャが送信座標の近傍で取得されたものか */
export function isMapCaptureFresh(
  capturePosition: GpsPosition | null,
  sendPosition: GpsPosition,
): boolean {
  if (!capturePosition) return false;
  return haversineDistance(capturePosition, sendPosition) <= MAP_CAPTURE_MAX_DRIFT_METERS;
}

/**
 * Pre-captures a map tile image when a dialog is open and GPS is available.
 * Returns mapDataUrl (base64 PNG), the frozen position the capture targets,
 * and isCapturing state. Resets when dialogOpen becomes false.
 *
 * capturePosition はキャプチャ開始時に凍結する。呼び出し側は RasterMapCapture の
 * 中心座標に必ずこれを渡すこと — ライブの GPS を渡すとキャプチャ中の移動で
 * 画像中心と記録座標が乖離し、送信時の鮮度判定（isMapCaptureFresh）が狂う。
 * キャプチャ失敗時は effect が新しい現在地で座標を凍結し直して再試行する。
 */
export function useMapPreCapture(dialogOpen: boolean, gpsPosition: GpsPosition | null) {
  const [mapDataUrl, setMapDataUrl] = useState<string | null>(null);
  const [capturePosition, setCapturePosition] = useState<GpsPosition | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  useEffect(() => {
    if (dialogOpen && gpsPosition && !mapDataUrl && !isCapturing) {
      setCapturePosition({ latitude: gpsPosition.latitude, longitude: gpsPosition.longitude });
      setIsCapturing(true);
    }
    if (!dialogOpen) {
      setMapDataUrl(null);
      setCapturePosition(null);
      setIsCapturing(false);
    }
  }, [dialogOpen, gpsPosition, mapDataUrl, isCapturing]);

  const handleCaptured = (dataUrl: string) => {
    setMapDataUrl(dataUrl);
    setIsCapturing(false);
  };

  const handleError = () => {
    setIsCapturing(false);
  };

  return { mapDataUrl, capturePosition, isCapturing, handleCaptured, handleError };
}
