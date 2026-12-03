import { renderHook } from '@testing-library/react';

import { useWebGLContextLossFallback } from '../useWebGLContextLossFallback';

describe('useWebGLContextLossFallback (Issue #66)', () => {
  let canvas: HTMLCanvasElement;
  let onSingleLoss: jest.Mock;
  let onThresholdExceeded: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    canvas = document.createElement('canvas');
    onSingleLoss = jest.fn();
    onThresholdExceeded = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const fire = (type: 'webglcontextlost' | 'webglcontextrestored') => {
    canvas.dispatchEvent(new Event(type, { cancelable: true }));
  };

  it('calls onSingleLoss for each loss below threshold', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost');
    fire('webglcontextlost');

    expect(onSingleLoss).toHaveBeenCalledTimes(2);
    expect(onThresholdExceeded).not.toHaveBeenCalled();
  });

  it('calls onThresholdExceeded after 3 losses within 30s', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextlost');

    expect(onThresholdExceeded).toHaveBeenCalledTimes(1);
    expect(onThresholdExceeded).toHaveBeenCalledWith({ count: 3, windowMs: 30_000 });
    // 3rd event must NOT also fire single-loss path (would re-trigger doomed remount).
    expect(onSingleLoss).toHaveBeenCalledTimes(2);
  });

  it('rolling window drops events older than 30s', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost'); // t=0
    fire('webglcontextlost'); // t=0
    jest.advanceTimersByTime(31_000); // older than window
    fire('webglcontextlost'); // t=31s — only this remains inside window

    expect(onThresholdExceeded).not.toHaveBeenCalled();
    expect(onSingleLoss).toHaveBeenCalledTimes(3);
  });

  it('suppresses further single-loss handlers after threshold fires', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextlost'); // fallback fires
    onSingleLoss.mockClear();
    fire('webglcontextlost');
    fire('webglcontextlost');

    expect(onSingleLoss).not.toHaveBeenCalled();
    expect(onThresholdExceeded).toHaveBeenCalledTimes(1);
  });

  it('does NOT reset counter on contextrestored by default', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextrestored');
    fire('webglcontextlost'); // 3rd within window — still trips fallback

    expect(onThresholdExceeded).toHaveBeenCalledTimes(1);
  });

  it('resets counter on contextrestored when resetOnRestored: true', () => {
    renderHook(() =>
      useWebGLContextLossFallback(canvas, {
        onSingleLoss,
        onThresholdExceeded,
        resetOnRestored: true,
      }),
    );

    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextrestored');
    fire('webglcontextlost'); // counter reset — only 1 of 3

    expect(onThresholdExceeded).not.toHaveBeenCalled();
    expect(onSingleLoss).toHaveBeenCalledTimes(3);
  });

  // Codex P2 regression coverage: the pre-PR-#110 code cancelled a pending
  // Canvas remount timeout from inside the `webglcontextrestored` handler.
  // The hook now surfaces an opt-in `onRestored` callback so the caller can
  // perform the same cancellation. Without these tests the regression would
  // silently return (stale timer remounts a just-restored context).
  it('invokes onRestored callback on each contextrestored event', () => {
    const onRestored = jest.fn();
    renderHook(() =>
      useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded, onRestored }),
    );

    fire('webglcontextrestored');
    fire('webglcontextrestored');

    expect(onRestored).toHaveBeenCalledTimes(2);
    // Counter must NOT be touched by onRestored callback itself (caller
    // should not have a reason to mutate the hook's internal state via
    // this path; only resetOnRestored does that, see test above).
    expect(onSingleLoss).not.toHaveBeenCalled();
    expect(onThresholdExceeded).not.toHaveBeenCalled();
  });

  it('still calls onRestored when resetOnRestored: true', () => {
    const onRestored = jest.fn();
    renderHook(() =>
      useWebGLContextLossFallback(canvas, {
        onSingleLoss,
        onThresholdExceeded,
        onRestored,
        resetOnRestored: true,
      }),
    );

    fire('webglcontextlost');
    fire('webglcontextrestored');

    // Both the reset-counter behavior AND the caller callback fire on the
    // same event — they are independent concerns.
    expect(onRestored).toHaveBeenCalledTimes(1);
    fire('webglcontextlost'); // counter was reset, so this is loss #1 again
    expect(onSingleLoss).toHaveBeenCalledTimes(2);
    expect(onThresholdExceeded).not.toHaveBeenCalled();
  });

  it('calls preventDefault on the loss event so the browser handles restore', () => {
    renderHook(() => useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }));

    const event = new Event('webglcontextlost', { cancelable: true });
    const spy = jest.spyOn(event, 'preventDefault');
    canvas.dispatchEvent(event);

    expect(spy).toHaveBeenCalled();
  });

  it('does nothing when canvasElement is null', () => {
    renderHook(() => useWebGLContextLossFallback(null, { onSingleLoss, onThresholdExceeded }));

    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextlost');

    expect(onSingleLoss).not.toHaveBeenCalled();
    expect(onThresholdExceeded).not.toHaveBeenCalled();
  });

  it('removes listeners on unmount', () => {
    const { unmount } = renderHook(() =>
      useWebGLContextLossFallback(canvas, { onSingleLoss, onThresholdExceeded }),
    );

    unmount();
    fire('webglcontextlost');
    fire('webglcontextlost');
    fire('webglcontextlost');

    expect(onSingleLoss).not.toHaveBeenCalled();
    expect(onThresholdExceeded).not.toHaveBeenCalled();
  });
});
