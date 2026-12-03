/**
 * Tests for StaticMap's render structure + single-state machine: no permanent skeleton,
 * decode-gated success, keyed loaded/error (no stale flash, no A→B→A resurrection),
 * stale-completion guard, and per-instance failure isolation.
 */
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

jest.mock('../useMapCapture');
import { useMapCapture } from '../useMapCapture';
import StaticMap from '../StaticMap';

const mockedUse = useMapCapture as jest.Mock;

// Controllable captureMap: each call records its options + a deferred we settle by hand.
type Deferred = {
  resolve: (url: string) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  center: [number, number];
};
let captures: Deferred[] = [];
let captureMap: jest.Mock;

const settleByLng = (lng: number, action: (d: Deferred) => void) => {
  const d = captures.find((c) => c.center[0] === lng);
  if (!d) throw new Error(`no capture for lng ${lng}`);
  action(d);
};

beforeAll(() => {
  class MockIntersectionObserver {
    private cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      // Reveal immediately.
      this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  (global as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
    MockIntersectionObserver;
});

beforeEach(() => {
  captures = [];
  captureMap = jest.fn((options: { center: [number, number] }, req?: { signal?: AbortSignal }) => {
    return new Promise<string>((resolve, reject) => {
      captures.push({ resolve, reject, signal: req?.signal, center: options.center });
    });
  });
  mockedUse.mockReturnValue({
    captureMap,
    isReady: true,
    isProcessing: false,
    error: null,
    getCachedImage: jest.fn(),
    clearCache: jest.fn(),
  });
});

const renderMap = (props: Partial<React.ComponentProps<typeof StaticMap>> = {}) =>
  render(<StaticMap center={[139.7, 35.68]} zoom={16} width={342} aspectRatio="16/9" {...props} />);

it('shows an <img> only after decode; skeleton clears on img load; fires onLoad once', async () => {
  const onLoad = jest.fn();
  renderMap({ onLoad });

  // Loading: skeleton present, no image yet.
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(screen.queryByRole('img')).toBeNull();

  await act(async () => settleByLng(139.7, (d) => d.resolve('data:image/png;base64,A')));

  const img = await screen.findByRole('img');
  expect(img).toHaveAttribute('src', 'data:image/png;base64,A');
  // Data URL received but not yet decoded → skeleton still up, onLoad not yet fired.
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(onLoad).not.toHaveBeenCalled();

  await act(async () => fireEvent.load(img));
  expect(screen.queryByRole('status')).toBeNull();
  expect(onLoad).toHaveBeenCalledTimes(1);
});

it('shows ErrorState + onError when the <img> fails to decode', async () => {
  const onError = jest.fn();
  renderMap({ onError });
  await act(async () => settleByLng(139.7, (d) => d.resolve('data:image/png;base64,A')));
  const img = await screen.findByRole('img');
  await act(async () => fireEvent.error(img));
  expect(screen.getByText(/failed to load map/i)).toBeInTheDocument();
  expect(onError).toHaveBeenCalledTimes(1);
});

it('shows ErrorState + onError when the capture rejects', async () => {
  const onError = jest.fn();
  renderMap({ onError });
  await act(async () => settleByLng(139.7, (d) => d.reject(new Error('capture boom'))));
  await waitFor(() => expect(screen.getByText(/failed to load map/i)).toBeInTheDocument());
  expect(onError).toHaveBeenCalledTimes(1);
});

it('treats an AbortError rejection as a normal cancel (no ErrorState / onError)', async () => {
  const onError = jest.fn();
  renderMap({ onError });
  await act(async () =>
    settleByLng(139.7, (d) => d.reject(new DOMException('aborted', 'AbortError'))),
  );
  expect(screen.queryByText(/failed to load map/i)).toBeNull();
  expect(onError).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toBeInTheDocument(); // still loading skeleton
});

it('does not show a stale image while a new center is pending', async () => {
  const { rerender } = renderMap({ center: [139.7, 35.68] });
  await act(async () => settleByLng(139.7, (d) => d.resolve('data:image/png;base64,A')));
  const imgA = await screen.findByRole('img');
  await act(async () => fireEvent.load(imgA)); // A fully loaded

  // Change center → B pending. A must NOT remain mounted.
  rerender(<StaticMap center={[140.0, 36.0]} zoom={16} width={342} aspectRatio="16/9" />);
  await waitFor(() => expect(captures.some((c) => c.center[0] === 140.0)).toBe(true));
  const stale = screen.queryByRole('img');
  expect(stale?.getAttribute('src') ?? null).not.toBe('data:image/png;base64,A');
  expect(screen.getByRole('status')).toBeInTheDocument(); // skeleton back while B loads
});

it('ignores a stale capture completing after the center changed (no overwrite)', async () => {
  const { rerender } = renderMap({ center: [139.7, 35.68] });
  rerender(<StaticMap center={[140.0, 36.0]} zoom={16} width={342} aspectRatio="16/9" />);
  await waitFor(() => expect(captures.some((c) => c.center[0] === 140.0)).toBe(true));

  // B resolves + loads first.
  await act(async () => settleByLng(140.0, (d) => d.resolve('data:image/png;base64,B')));
  const imgB = await screen.findByRole('img');
  await act(async () => fireEvent.load(imgB));
  expect(imgB).toHaveAttribute('src', 'data:image/png;base64,B');

  // Now the stale A capture resolves late — must be ignored.
  await act(async () => settleByLng(139.7, (d) => d.resolve('data:image/png;base64,A')));
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,B');
});

it('isolates failure across siblings: 1 fails, the other 2 render maps', async () => {
  render(
    <>
      <StaticMap center={[1, 1]} zoom={16} width={342} aspectRatio="16/9" />
      <StaticMap center={[2, 2]} zoom={16} width={342} aspectRatio="16/9" />
      <StaticMap center={[3, 3]} zoom={16} width={342} aspectRatio="16/9" />
    </>,
  );
  await waitFor(() => expect(captures.length).toBe(3));

  await act(async () => {
    settleByLng(1, (d) => d.resolve('data:image/png;base64,ONE'));
    settleByLng(2, (d) => d.reject(new Error('two failed')));
    settleByLng(3, (d) => d.resolve('data:image/png;base64,THREE'));
  });

  const imgs = await screen.findAllByRole('img');
  await act(async () => imgs.forEach((img) => fireEvent.load(img)));
  expect(screen.getAllByRole('img')).toHaveLength(2);
  expect(screen.getByText(/failed to load map/i)).toBeInTheDocument();
});
