'use client';

import React, { useState, useRef, useCallback, useEffect, memo } from 'react';
import { MapCaptureContext } from './context';
import type {
  MapCaptureContextValue,
  MapCaptureProviderProps,
  CaptureOptions,
  CaptureRequestOptions,
  CapturedImage,
} from './context';
import { MAP_CONFIG, generateCacheKey, isCacheValid } from './utils';
import {
  captureRasterMap,
  CaptureTimeoutError,
  MAPLIBRE_TO_RASTER_ZOOM_OFFSET,
} from './rasterCapture';

/** Whole-capture budget owned by the provider. Must exceed the util's per-tile timeout. */
const JOB_TIMEOUT_MS = 8000;

/** Options with every optional field resolved (pixelRatio defaults to 1 for legacy callers). */
type NormalizedCaptureOptions = CaptureOptions & {
  bearing: number;
  pitch: number;
  pixelRatio: number;
};

type Subscriber = {
  resolve: (dataUrl: string) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

type PendingJob = {
  key: string;
  options: NormalizedCaptureOptions;
  state: 'queued' | 'running' | 'settled';
  controller: AbortController;
  subscribers: Set<Subscriber>;
  timer: ReturnType<typeof setTimeout> | null;
};

const abortError = (): DOMException => new DOMException('Capture aborted', 'AbortError');

const normalizeOptions = (options: CaptureOptions): NormalizedCaptureOptions => ({
  ...options,
  bearing: options.bearing ?? 0,
  pitch: options.pitch ?? 0,
  pixelRatio: options.pixelRatio ?? 1,
});

export const MapCaptureProvider: React.FC<MapCaptureProviderProps> = memo(
  ({ children, maxCacheSize = 50, cacheDuration = MAP_CONFIG.CACHE_DURATION }) => {
    // Ready immediately — capture no longer depends on an off-screen map registering.
    const [isReady] = useState(true);
    const [isProcessing, setIsProcessing] = useState(false);

    const imageCacheRef = useRef<Map<string, CapturedImage>>(new Map());
    const jobsRef = useRef<Map<string, PendingJob>>(new Map());
    const queueRef = useRef<PendingJob[]>([]);
    const processingRef = useRef(false);
    const mountedRef = useRef(true);

    const manageCacheSize = useCallback(
      (cache: Map<string, CapturedImage>) => {
        if (cache.size <= maxCacheSize) return cache;
        const entries = Array.from(cache.entries());
        entries.sort((a, b) => a[1].timestamp - b[1].timestamp);
        return new Map(entries.slice(-maxCacheSize));
      },
      [maxCacheSize],
    );

    // Detach a subscriber's abort listener (called exactly once per subscriber on settle).
    const detach = (sub: Subscriber) => {
      if (sub.signal && sub.onAbort) sub.signal.removeEventListener('abort', sub.onAbort);
    };

    const resolveSubscribers = useCallback((job: PendingJob, dataUrl: string) => {
      for (const sub of job.subscribers) {
        detach(sub);
        sub.resolve(dataUrl);
      }
      job.subscribers.clear();
    }, []);

    const rejectSubscribers = useCallback((job: PendingJob, error: Error) => {
      for (const sub of job.subscribers) {
        detach(sub);
        sub.reject(error);
      }
      job.subscribers.clear();
    }, []);

    const runJob = useCallback(
      async (job: PendingJob) => {
        job.state = 'running';

        const timeoutPromise = new Promise<never>((_, reject) => {
          job.timer = setTimeout(() => {
            job.controller.abort();
            reject(new CaptureTimeoutError());
          }, JOB_TIMEOUT_MS);
        });

        try {
          // No rounding: a fractional zoom yields a non-integer rasterZoom, which
          // captureRasterMap rejects explicitly (integers only) instead of silently
          // rendering a different scale than the caller asked for.
          const rasterZoom = job.options.zoom + MAPLIBRE_TO_RASTER_ZOOM_OFFSET;
          const dataUrl = await Promise.race([
            captureRasterMap(job.options, {
              pixelRatio: job.options.pixelRatio,
              rasterZoom,
              // Strict blank-map contract: every visible tile must load, and the canvas
              // stays transparent under the tiles so the alpha backstop can catch a
              // "loaded but empty" capture. A transient tile failure rejects (not cached);
              // recovery comes from re-mount/next request rather than a weaker success.
              maxMissingVisibleTiles: 0,
              signal: job.controller.signal,
            }),
            timeoutPromise,
          ]);

          // Aborted while running (all subscribers left): do NOT cache; subscribers already
          // rejected via their own onAbort.
          if (job.controller.signal.aborted) return;

          const captured: CapturedImage = {
            id: job.key,
            dataUrl,
            options: job.options,
            timestamp: Date.now(),
          };
          imageCacheRef.current.set(job.key, captured);
          imageCacheRef.current = manageCacheSize(imageCacheRef.current);
          resolveSubscribers(job, dataUrl);
        } catch (err) {
          // Failures are never cached; reject any remaining subscribers (an all-abort job has
          // none left, so this is a no-op there).
          const error = err instanceof Error ? err : new Error('Map capture failed');
          rejectSubscribers(job, error);
        } finally {
          if (job.timer) {
            clearTimeout(job.timer);
            job.timer = null;
          }
          if (jobsRef.current.get(job.key) === job) jobsRef.current.delete(job.key);
          job.state = 'settled';
        }
      },
      [manageCacheSize, resolveSubscribers, rejectSubscribers],
    );

    const processQueue = useCallback(async () => {
      if (processingRef.current) return;
      processingRef.current = true;
      if (mountedRef.current) setIsProcessing(true);
      try {
        while (queueRef.current.length > 0) {
          const job = queueRef.current.shift();
          if (!job) continue;
          // Skip jobs abandoned before start.
          if (job.state === 'settled' || job.subscribers.size === 0) {
            if (jobsRef.current.get(job.key) === job) jobsRef.current.delete(job.key);
            continue;
          }
          await runJob(job);
        }
      } finally {
        processingRef.current = false;
        if (mountedRef.current) setIsProcessing(false);
      }
    }, [runJob]);

    const captureMap = useCallback(
      (options: CaptureOptions, request?: CaptureRequestOptions): Promise<string> => {
        const signal = request?.signal;
        if (signal?.aborted) return Promise.reject(abortError());

        const normalized = normalizeOptions(options);
        const key = generateCacheKey(normalized);

        const cached = imageCacheRef.current.get(key);
        if (cached && isCacheValid(cached.timestamp, cacheDuration)) {
          return Promise.resolve(cached.dataUrl);
        }

        return new Promise<string>((resolve, reject) => {
          let job = jobsRef.current.get(key);
          if (!job) {
            job = {
              key,
              options: normalized,
              state: 'queued',
              controller: new AbortController(),
              subscribers: new Set(),
              timer: null,
            };
            jobsRef.current.set(key, job);
            queueRef.current.push(job);
          }
          const currentJob = job;

          const subscriber: Subscriber = { resolve, reject, signal };
          if (signal) {
            const onAbort = () => {
              if (!currentJob.subscribers.has(subscriber)) return;
              currentJob.subscribers.delete(subscriber);
              reject(abortError());
              if (currentJob.subscribers.size > 0) return;
              // Last subscriber left.
              if (currentJob.state === 'queued') {
                const qi = queueRef.current.indexOf(currentJob);
                if (qi >= 0) queueRef.current.splice(qi, 1);
                if (jobsRef.current.get(currentJob.key) === currentJob) {
                  jobsRef.current.delete(currentJob.key);
                }
                if (currentJob.timer) {
                  clearTimeout(currentJob.timer);
                  currentJob.timer = null;
                }
                currentJob.state = 'settled';
              } else if (currentJob.state === 'running') {
                // Remove from the dedup map FIRST (identity-checked), THEN abort, so an
                // immediate same-key re-request starts a fresh job.
                if (jobsRef.current.get(currentJob.key) === currentJob) {
                  jobsRef.current.delete(currentJob.key);
                }
                currentJob.controller.abort();
              }
            };
            subscriber.onAbort = onAbort;
            signal.addEventListener('abort', onAbort, { once: true });
          }

          currentJob.subscribers.add(subscriber);
          void processQueue();
        });
      },
      [cacheDuration, processQueue],
    );

    const getCachedImage = useCallback(
      (id: string): CapturedImage | undefined => {
        const cached = imageCacheRef.current.get(id);
        return cached && isCacheValid(cached.timestamp, cacheDuration) ? cached : undefined;
      },
      [cacheDuration],
    );

    const clearCache = useCallback(() => {
      imageCacheRef.current = new Map();
    }, []);

    // Abort everything in flight on unmount; reject waiting subscribers.
    useEffect(() => {
      mountedRef.current = true;
      const jobs = jobsRef.current;
      const queue = queueRef.current;
      return () => {
        mountedRef.current = false;
        for (const job of jobs.values()) {
          if (job.timer) {
            clearTimeout(job.timer);
            job.timer = null;
          }
          for (const sub of job.subscribers) {
            if (sub.signal && sub.onAbort) sub.signal.removeEventListener('abort', sub.onAbort);
            sub.reject(abortError());
          }
          job.subscribers.clear();
          job.controller.abort();
          job.state = 'settled';
        }
        jobs.clear();
        queue.length = 0;
      };
    }, []);

    const value: MapCaptureContextValue = {
      captureMap,
      getCachedImage,
      clearCache,
      isReady,
      isProcessing,
      error: null,
    };

    return <MapCaptureContext.Provider value={value}>{children}</MapCaptureContext.Provider>;
  },
);

MapCaptureProvider.displayName = 'MapCaptureProvider';
