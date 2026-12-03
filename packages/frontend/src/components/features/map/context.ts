import { createContext } from 'react';

export interface CaptureOptions {
  center: [number, number];
  zoom: number;
  width: number;
  height: number;
  bearing?: number;
  pitch?: number;
  /**
   * Output device-pixel ratio for the raster capture; the provider normalizes a missing
   * value to `1`. `StaticMap` computes it once via `effectivePixelRatio()`; the mint path
   * passes `2`.
   */
  pixelRatio?: number;
}

/** Options accepted by `captureMap`. `signal` cancels this individual request. */
export interface CaptureRequestOptions {
  signal?: AbortSignal;
}

export interface CapturedImage {
  id: string;
  dataUrl: string;
  options: CaptureOptions;
  timestamp: number;
}

export interface MapCaptureContextValue {
  captureMap: (options: CaptureOptions, request?: CaptureRequestOptions) => Promise<string>;
  getCachedImage: (id: string) => CapturedImage | undefined;
  clearCache: () => void;
  isReady: boolean;
  isProcessing: boolean;
}

export type MapCaptureProviderProps = {
  children: React.ReactNode;
  maxCacheSize?: number;
  cacheDuration?: number;
};

export const MapCaptureContext = createContext<MapCaptureContextValue | null>(null);
