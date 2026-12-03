import { createContext } from 'react';

export interface CaptureOptions {
  center: [number, number];
  zoom: number;
  width: number;
  height: number;
  bearing?: number;
  pitch?: number;
  /**
   * Output device-pixel ratio for the raster capture. Optional for backward
   * compatibility with legacy callers (e.g. the deprecated `MapPlane`); the provider
   * normalizes a missing value to `1`. `StaticMap` computes it once via
   * `effectivePixelRatio()`; the mint path passes `2`.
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
  /** @deprecated Always `null`. Per-instance failures are surfaced by each `StaticMap`
   *  locally; a shared error would fan out to every sibling map. Slated for removal. */
  error: string | null;
}

export type MapCaptureProviderProps = {
  children: React.ReactNode;
  /** @deprecated No-op since the raster-capture migration (was forwarded to the WebGL
   *  HiddenMap, now deleted). Kept for API stability; slated for removal. */
  defaultAspectRatio?: string;
  /** @deprecated No-op since the raster-capture migration. Slated for removal. */
  defaultWidth?: number;
  maxCacheSize?: number;
  cacheDuration?: number;
};

export const MapCaptureContext = createContext<MapCaptureContextValue | null>(null);
