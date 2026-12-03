import { useRef } from 'react';
import { render } from '@testing-library/react';
import { useStableResizeObserver } from '../useStableResizeObserver';

const observe = jest.fn();
const originalResizeObserver = global.ResizeObserver;
beforeAll(() => {
  global.ResizeObserver = jest.fn(() => ({ observe, disconnect: jest.fn(), unobserve: jest.fn() }));
});
afterAll(() => {
  global.ResizeObserver = originalResizeObserver;
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function Probe({ showTarget }: { showTarget: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useStableResizeObserver(ref);
  return showTarget ? <div ref={ref} data-testid="target" /> : <p>loading</p>;
}

it('observes an element that only mounts after the rAF search gave up', () => {
  const { rerender, getByTestId } = render(<Probe showTarget={false} />);
  // Well past the ~50-frame (~830ms) search window.
  jest.advanceTimersByTime(5_000);
  expect(observe).not.toHaveBeenCalled();

  rerender(<Probe showTarget />);
  expect(observe).toHaveBeenCalledWith(getByTestId('target'));
});
