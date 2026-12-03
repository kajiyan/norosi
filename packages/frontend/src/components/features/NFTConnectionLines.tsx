import { LineLayer, PathLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { GradientSegment, SignalPath } from '@/utils/mapDataTransform';

interface CreateNFTConnectionLinesProps {
  gradientSegments: GradientSegment[];
  zoom: number;
  layerId?: string;
}

/** Line width in pixels, shared by the NFT and the signal links: 2-6px, growing with the zoom */
const lineWidthAt = (zoom: number) => Math.max(2, Math.min(6, zoom - 8));

/** Dash pattern of a temporary signal's link, in screen pixels */
const DASH_PX = { on: 8, off: 6 };
// dash + highPrecisionDash: the dash runs continuously along the whole path (its length is
// summed once on the CPU, when the data changes) instead of restarting at each of the 24
// gradient vertices. One instance for every layer, so deck.gl never recompiles the shader.
const DASH_EXTENSION = new PathStyleExtension({ dash: true, highPrecisionDash: true });

/**
 * Creates a deck.gl LineLayer for NFT connection lines with gradient colors.
 *
 * This is a pure function that creates a LineLayer based on pre-calculated gradient segments.
 * The gradient segments should be computed in the parent component using useMemo for performance.
 *
 * Based on the reference implementation from map-experiments/OpenFreeMapReactGL.tsx
 *
 * @param gradientSegments - Pre-calculated gradient segments from createGradientSegments()
 * @param zoom - Current map zoom level (affects line width)
 * @returns LineLayer instance or null if no data
 */
export function createNFTConnectionLines({
  gradientSegments,
  zoom,
  layerId = 'nft-connection-lines',
}: CreateNFTConnectionLinesProps): LineLayer | null {
  if (gradientSegments.length === 0) {
    return null;
  }

  return new LineLayer({
    id: layerId,
    data: gradientSegments,
    getSourcePosition: (d: GradientSegment) => d.source,
    getTargetPosition: (d: GradientSegment) => d.target,
    getColor: (d: GradientSegment) => d.color,
    getWidth: lineWidthAt(zoom),
    widthUnits: 'pixels',
    capRounded: true,
    jointRounded: true,
    parameters: {
      depthTest: false,
    },
    updateTriggers: {
      getColor: [gradientSegments],
      getWidth: [zoom],
    },
  });
}

/**
 * The dashed links to/from temporary signals, drawn by the GPU: a PathLayer with a color
 * per vertex (the gradient) and PathStyleExtension's dashes. `getDashArray` is in units of
 * HALF the line width (PathLayer's shader divides lengths by `width / 2`; the docs only say
 * "relative to the width"), so `DASH_PX / (width / 2)` keeps the dashes 8px/6px at every
 * zoom; a zoom change only updates the width and that ratio (constants), never the vertex
 * buffers. The dash ends stay square: round caps grow into the gaps by half the width at
 * each end and close the 6px gap once the line is 6px wide (LineLayer had no caps either).
 */
export function createSignalConnectionPaths({
  paths,
  zoom,
  layerId = 'signal-connection-lines',
}: {
  paths: SignalPath[];
  zoom: number;
  layerId?: string;
}): PathLayer | null {
  if (paths.length === 0) {
    return null;
  }
  const width = lineWidthAt(zoom);
  const halfWidth = width / 2;

  return new PathLayer({
    id: layerId,
    data: paths,
    getPath: (d: SignalPath) => d.path,
    getColor: (d: SignalPath) => d.colors,
    getWidth: width,
    widthUnits: 'pixels',
    getDashArray: [DASH_PX.on / halfWidth, DASH_PX.off / halfWidth],
    extensions: [DASH_EXTENSION],
    parameters: {
      depthTest: false,
    },
  });
}
