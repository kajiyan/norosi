/**
 * @fileoverview useWebGLSmoke hook - React integration for the WebGL smoke pipeline
 *
 * Owns the pipeline lifecycle and a dirty-flag rAF loop: consumers call
 * `invalidate()` whenever the Paper.js source canvas may have repainted
 * (animation frame, scroll-driven view pan, wave re-render, resize), and the
 * loop re-uploads + re-filters at most once per rAF. The visible output can
 * lag the hidden source by ≤1 frame, which is imperceptible because the
 * source is never shown.
 *
 * On any failure (pipeline creation, GL context loss) `onFallback` fires so
 * Norosi2D can downgrade to the CSS reference-filter path.
 */

import { useEffect, useRef, useCallback } from 'react';
import type { FilterConfig } from '../types';
import { createSmokePipeline, type SmokePipeline } from '../webgl/smokePipeline';

export interface UseWebGLSmokeReturn {
  /** Marks the source canvas dirty; the next rAF re-renders the output */
  invalidate: () => void;
}

export function useWebGLSmoke(
  sourceCanvas: HTMLCanvasElement | null,
  outputCanvas: HTMLCanvasElement | null,
  enabled: boolean,
  filterConfig: FilterConfig,
  onFallback: () => void,
): UseWebGLSmokeReturn {
  const pipelineRef = useRef<SmokePipeline | null>(null);
  // Frames left to render. 2, not a boolean: Paper.js paints the source in its
  // OWN rAF, which may run after ours in the same frame — rendering the next
  // frame too guarantees the painted state is captured (no stale/blank output)
  const dirtyFramesRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  // Keep the latest fallback callback without re-creating the pipeline
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  const invalidate = useCallback((): void => {
    dirtyFramesRef.current = 2;
  }, []);

  useEffect(() => {
    if (!enabled || !sourceCanvas || !outputCanvas) return;

    const pipeline = createSmokePipeline(
      outputCanvas,
      {
        gaussianBlur: filterConfig.GAUSSIAN_BLUR,
        dilateRadius: filterConfig.HALFTONE_RADIUS,
        posterizeLevels: filterConfig.POSTERIZE_LEVELS,
        blendMode: filterConfig.BLEND_MODE,
      },
      () => onFallbackRef.current(),
    );
    if (!pipeline) {
      onFallbackRef.current();
      return;
    }
    pipelineRef.current = pipeline;
    dirtyFramesRef.current = 2; // first frames

    const loop = (): void => {
      rafRef.current = requestAnimationFrame(loop);
      if (dirtyFramesRef.current <= 0) return;
      if (sourceCanvas.width === 0 || sourceCanvas.height === 0) return; // pre-layout

      // Keep the output element aligned with the source's CSS box
      if (outputCanvas.style.width !== sourceCanvas.style.width) {
        outputCanvas.style.width = sourceCanvas.style.width;
      }
      if (outputCanvas.style.height !== sourceCanvas.style.height) {
        outputCanvas.style.height = sourceCanvas.style.height;
      }

      dirtyFramesRef.current -= 1;
      pipeline.render(sourceCanvas);
    };
    rafRef.current = requestAnimationFrame(loop);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pipeline.dispose();
      pipelineRef.current = null;
    };
  }, [enabled, sourceCanvas, outputCanvas, filterConfig]);

  return { invalidate };
}
