import { act, renderHook } from '@testing-library/react';
import { ON_SCREEN_SETTLE_MS, useOnScreen } from '../useOnScreen';

// An IntersectionObserver whose reports the test delivers itself, one or several per callback
let deliver: IntersectionObserverCallback = () => {};
const observed = new Set<Element>();
const originalIO = global.IntersectionObserver;

beforeAll(() => {
  class MockIntersectionObserver {
    constructor(cb: IntersectionObserverCallback) {
      deliver = cb;
    }
    observe(el: Element) {
      observed.add(el);
    }
    unobserve(el: Element) {
      observed.delete(el);
    }
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  global.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  global.IntersectionObserver = originalIO;
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup() {
  const el = document.createElement('div');
  const ref = { current: el }; // one object, as useRef gives
  const hook = renderHook(() => useOnScreen(ref));
  const report = (...onScreen: boolean[]) =>
    act(() =>
      deliver(
        onScreen.map(
          (on) => ({ target: el, isIntersecting: on, intersectionRatio: on ? 1 : 0 }) as never,
        ),
        {} as IntersectionObserver,
      ),
    );
  const settle = () => act(() => jest.advanceTimersByTime(ON_SCREEN_SETTLE_MS));
  return { ...hook, el, report, settle };
}

describe('useOnScreen', () => {
  it('is off screen until the first report, which applies at once', () => {
    const { result, report } = setup();
    expect(result.current).toBe(false);
    report(true);
    expect(result.current).toBe(true);
  });

  it('never turns on for an element mounted off screen', () => {
    const { result, report, settle } = setup();
    report(false);
    settle();
    expect(result.current).toBe(false);
  });

  it('takes the latest of several reports delivered together', () => {
    const { result, report } = setup();
    report(false, true); // mounted off screen, then a layout shift brought it on
    expect(result.current).toBe(true);
  });

  it('holds an "off screen" right after mount until it settles, then applies the latest', () => {
    const shifted = setup();
    shifted.report(true);
    shifted.report(false);
    expect(shifted.result.current).toBe(true);
    shifted.settle();
    expect(shifted.result.current).toBe(false);

    const backOn = setup();
    backOn.report(true);
    backOn.report(false);
    backOn.report(true);
    backOn.settle();
    expect(backOn.result.current).toBe(true);
  });

  it('applies a first report that comes after the settle time, and every report from then on', () => {
    const { result, report, settle } = setup();
    settle();
    report(true);
    expect(result.current).toBe(true);
    report(false);
    expect(result.current).toBe(false);
  });

  it('stops observing on unmount', () => {
    const { el, unmount } = setup();
    expect(observed.has(el)).toBe(true);
    unmount();
    expect(observed.has(el)).toBe(false);
  });
});
