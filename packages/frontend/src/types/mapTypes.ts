import type { Signal, Token } from '@/types/index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MapLibreMap = any;

// Map Event Types
export interface MapErrorEvent {
  error: Error;
  target: MapLibreMap;
  originalEvent?: Event;
}

export interface MapMoveEvent {
  viewState: {
    zoom: number;
    latitude: number;
    longitude: number;
    bearing: number;
    pitch: number;
  };
  target: MapLibreMap;
  originalEvent?: MouseEvent | TouchEvent | WheelEvent;
}

// Map State Types
export interface MapViewportState {
  zoom: number;
  center: [number, number];
  bounds: [number, number, number, number]; // [west, south, east, north]
}

// Processed Token Types (V3.1)
export interface ProcessedToken extends Token {
  numericLatitude: number;
  numericLongitude: number;
  numericElevation: number;
  numericColorIndex: number; // Changed from numericWeather in V3.1
  numericGeneration: number;
  numericTree: number;
  /** Tree index (0-based position within tree) for badge display */
  numericTreeIndex: number;
  /** Unix timestamp (seconds) when NFT was minted */
  createdAtTimestamp: number;
  /** Unix timestamp (seconds) of first reference, or null if none */
  firstReferenceAt: number | null;
  /** Temporary signals only: the root of their relay chain (Signal.rootId / rootType). Absent on NFTs. */
  rootId?: string;
  rootType?: Signal['rootType'];
}

// Hook Return Types
export interface MapStateHook {
  currentZoom: number;
  currentBounds: [number, number, number, number] | null;
  mapError: Error | null;
  handlers: {
    handleMapLoad: () => void;
    handleMapError: (error: MapErrorEvent) => void;
    handleMove: (evt: MapMoveEvent) => void;
  };
}
