/**
 * A measured bar animates only while it is on screen, with enough copies of its text for the
 * window its CSS actually draws (measured, not a constant).
 */
import React from 'react';
import { act, render } from '@testing-library/react';
import { ON_SCREEN_SETTLE_MS } from '@/hooks/useOnScreen';
import { TokenMessageBar } from '../TokenMessageBar';

let deliver: IntersectionObserverCallback = () => {};
const originalIO = global.IntersectionObserver;
const UNIT_PX = 120; // one copy of the text (scrollWidth); + the 6px default gap = period 126

beforeAll(() => {
  class MockIntersectionObserver {
    constructor(cb: IntersectionObserverCallback) {
      deliver = cb;
    }
    observe() {}
    unobserve() {}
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

let windowPx = 88;
beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(UNIT_PX);
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('token-message-bar__rotator') ? windowPx : 0;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function renderBar() {
  const { container } = render(<TokenMessageBar msg="のろし　" />);
  const bar = container.querySelector('.token-message-bar')!;
  const track = container.querySelector('.token-message-bar__track')!;
  const report = (onScreen: boolean) =>
    act(() =>
      deliver(
        [{ target: bar, isIntersecting: onScreen, intersectionRatio: onScreen ? 1 : 0 } as never],
        {} as IntersectionObserver,
      ),
    );
  const animating = () =>
    track.classList.contains('token-message-bar__track--animated') &&
    track.classList.contains('token-message-bar__track--visible');
  return { track, report, animating };
}

describe('TokenMessageBar', () => {
  it('animates a measured bar on screen, and stops once it scrolls off', () => {
    const { report, animating } = renderBar();
    expect(animating()).toBe(false); // nothing reported yet
    report(true);
    expect(animating()).toBe(true);

    act(() => jest.advanceTimersByTime(ON_SCREEN_SETTLE_MS));
    report(false);
    expect(animating()).toBe(false);
  });

  it('never animates a bar mounted off screen', () => {
    const { report, animating } = renderBar();
    report(false);
    act(() => jest.advanceTimersByTime(ON_SCREEN_SETTLE_MS));
    expect(animating()).toBe(false);
  });

  it('copies the text for the window the CSS draws, measured', () => {
    windowPx = 88;
    expect(renderBar().track.children).toHaveLength(2); // ceil((88 + 126) / 125)
    windowPx = 300;
    expect(renderBar().track.children).toHaveLength(4); // ceil((300 + 126) / 125)
  });
});
