/**
 * Tests for MapCaptureProvider: subscriber-managed lazy jobs, per-instance error
 * isolation, dedup, per-instance cancel, immediate re-request after abort, job timeout,
 * caching. `captureRasterMap` is mocked; the provider logic is under test.
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';

jest.mock('../rasterCapture', () => {
  const actual = jest.requireActual('../rasterCapture');
  return { ...actual, captureRasterMap: jest.fn() };
});

import { captureRasterMap, CaptureTimeoutError } from '../rasterCapture';
import { MapCaptureProvider } from '../MapCaptureContext';
import { useMapCapture } from '../useMapCapture';
import type { CaptureOptions } from '../context';

const mockCapture = captureRasterMap as jest.Mock;

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <MapCaptureProvider>{children}</MapCaptureProvider>
);

const opts = (over: Partial<CaptureOptions> = {}): CaptureOptions => ({
  center: [139.7, 35.68],
  zoom: 16,
  width: 342,
  height: 192,
  pixelRatio: 2,
  ...over,
});

/** A promise plus its resolve/reject, for controlling the mocked capture. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockCapture.mockReset();
});

it('resolves a capture and caches it (second identical call does not re-capture)', async () => {
  mockCapture.mockResolvedValue('data:image/png;base64,A');
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  let first!: string;
  await act(async () => {
    first = await result.current.captureMap(opts());
  });
  expect(first).toBe('data:image/png;base64,A');

  let second!: string;
  await act(async () => {
    second = await result.current.captureMap(opts());
  });
  expect(second).toBe('data:image/png;base64,A');
  expect(mockCapture).toHaveBeenCalledTimes(1); // served from cache
});

it('captures with the strict blank-map contract and an unrounded zoom offset', async () => {
  mockCapture.mockResolvedValue('data:image/png;base64,Z');
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  await act(async () => {
    await result.current.captureMap(opts({ zoom: 16 }));
  });
  const [, cfg] = mockCapture.mock.calls[0];
  expect(cfg).toMatchObject({ rasterZoom: 17, maxMissingVisibleTiles: 0 }); // zoom + 1 offset
  expect(cfg.background).toBeUndefined(); // transparent under tiles → alpha backstop active

  // Fractional zoom is passed through UNROUNDED — the util rejects non-integer
  // rasterZoom explicitly rather than silently rendering a different scale.
  await act(async () => {
    await result.current.captureMap(opts({ zoom: 15.5 })).catch(() => {});
  });
  expect(mockCapture.mock.calls[1][1].rasterZoom).toBe(16.5);
});

it('uses distinct keys for distinct centers', async () => {
  mockCapture.mockResolvedValue('data:image/png;base64,X');
  const { result } = renderHook(() => useMapCapture(), { wrapper });
  await act(async () => {
    await result.current.captureMap(opts({ center: [139.7, 35.68] }));
    await result.current.captureMap(opts({ center: [140.0, 36.0] }));
  });
  expect(mockCapture).toHaveBeenCalledTimes(2);
});

it('isolates failures: one rejects without setting a shared error or blocking others', async () => {
  mockCapture
    .mockRejectedValueOnce(new Error('tile boom'))
    .mockResolvedValueOnce('data:image/png;base64,OK');
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  await act(async () => {
    await expect(result.current.captureMap(opts({ center: [1, 1] }))).rejects.toThrow('tile boom');
    await expect(result.current.captureMap(opts({ center: [2, 2] }))).resolves.toBe(
      'data:image/png;base64,OK',
    );
  });
  expect(result.current.error).toBeNull(); // no shared-error fan-out
});

it('does not cache a failed capture (re-request re-invokes)', async () => {
  mockCapture
    .mockRejectedValueOnce(new Error('fail'))
    .mockResolvedValueOnce('data:image/png;base64,B');
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  await act(async () => {
    await expect(result.current.captureMap(opts())).rejects.toThrow('fail');
  });
  await act(async () => {
    await expect(result.current.captureMap(opts())).resolves.toBe('data:image/png;base64,B');
  });
  expect(mockCapture).toHaveBeenCalledTimes(2);
});

it('dedups concurrent identical requests into one capture; both resolve', async () => {
  const d = deferred<string>();
  mockCapture.mockReturnValue(d.promise);
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  let p1!: Promise<string>;
  let p2!: Promise<string>;
  await act(async () => {
    p1 = result.current.captureMap(opts());
    p2 = result.current.captureMap(opts());
  });
  await act(async () => {
    d.resolve('data:image/png;base64,SHARED');
    await Promise.resolve();
  });
  await expect(p1).resolves.toBe('data:image/png;base64,SHARED');
  await expect(p2).resolves.toBe('data:image/png;base64,SHARED');
  expect(mockCapture).toHaveBeenCalledTimes(1);
});

it('cancels one subscriber without affecting another sharing the job', async () => {
  const d = deferred<string>();
  mockCapture.mockReturnValue(d.promise);
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  const ac = new AbortController();
  let pAbort!: Promise<string>;
  let pKeep!: Promise<string>;
  await act(async () => {
    pAbort = result.current.captureMap(opts(), { signal: ac.signal });
    pKeep = result.current.captureMap(opts());
  });
  const abortAssertion = expect(pAbort).rejects.toMatchObject({ name: 'AbortError' });
  await act(async () => {
    ac.abort();
    d.resolve('data:image/png;base64,KEEP');
    await Promise.resolve();
  });
  await abortAssertion;
  await expect(pKeep).resolves.toBe('data:image/png;base64,KEEP');
});

it('starts a fresh job when a running job is fully aborted, then re-requested', async () => {
  const d2 = deferred<string>();
  // First capture honours the abort signal (as the real util does), so the aborted
  // running job settles promptly instead of hanging until the job timeout.
  mockCapture.mockImplementationOnce(
    (_options: unknown, cfg: { signal: AbortSignal }) =>
      new Promise<string>((_resolve, reject) => {
        cfg.signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );
  mockCapture.mockReturnValueOnce(d2.promise);
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  const ac = new AbortController();
  let pAborted!: Promise<string>;
  await act(async () => {
    pAborted = result.current.captureMap(opts(), { signal: ac.signal });
  });
  const abortedAssertion = expect(pAborted).rejects.toMatchObject({ name: 'AbortError' });
  await act(async () => {
    ac.abort(); // only subscriber gone while running → job dropped from dedup map
    await Promise.resolve();
  });
  await abortedAssertion;

  // Immediate re-request of the same key must create a fresh job (2nd capture call).
  let pFresh!: Promise<string>;
  await act(async () => {
    pFresh = result.current.captureMap(opts());
  });
  await act(async () => {
    d2.resolve('data:image/png;base64,FRESH');
    await Promise.resolve();
  });
  await expect(pFresh).resolves.toBe('data:image/png;base64,FRESH');
  expect(mockCapture).toHaveBeenCalledTimes(2);
});

it('rejects an already-aborted request immediately (before cache/capture)', async () => {
  mockCapture.mockResolvedValue('x');
  const { result } = renderHook(() => useMapCapture(), { wrapper });
  const ac = new AbortController();
  ac.abort();
  await act(async () => {
    await expect(result.current.captureMap(opts(), { signal: ac.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
  expect(mockCapture).not.toHaveBeenCalled();
});

it('times out a stuck capture with CaptureTimeoutError and continues the queue', async () => {
  jest.useFakeTimers();
  const stuck = deferred<string>();
  mockCapture
    .mockReturnValueOnce(stuck.promise)
    .mockResolvedValueOnce('data:image/png;base64,NEXT');
  const { result } = renderHook(() => useMapCapture(), { wrapper });

  let pStuck!: Promise<string>;
  await act(async () => {
    pStuck = result.current.captureMap(opts({ center: [10, 10] }));
  });
  const stuckAssertion = expect(pStuck).rejects.toBeInstanceOf(CaptureTimeoutError);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(9000); // > JOB_TIMEOUT_MS (8000)
  });
  await stuckAssertion;

  // Queue still works afterward.
  let pNext!: Promise<string>;
  await act(async () => {
    pNext = result.current.captureMap(opts({ center: [11, 11] }));
    await jest.advanceTimersByTimeAsync(0);
  });
  await expect(pNext).resolves.toBe('data:image/png;base64,NEXT');
  jest.useRealTimers();
});

it('rejects pending subscribers on provider unmount', async () => {
  const d = deferred<string>();
  mockCapture.mockReturnValue(d.promise);
  const { result, unmount } = renderHook(() => useMapCapture(), { wrapper });

  let pending!: Promise<string>;
  await act(async () => {
    pending = result.current.captureMap(opts());
  });
  const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await act(async () => {
    unmount();
  });
  await assertion;
});
