import { startTimer, stopTimer, isTimerRunning, cancelTimer } from '../timers';

describe('timers', () => {
  beforeEach(() => {
    cancelTimer('test');
    cancelTimer('a');
    cancelTimer('b');
  });

  it('returns duration in seconds when stopped', () => {
    jest.useFakeTimers();

    startTimer('test');
    jest.advanceTimersByTime(3000);
    const duration = stopTimer('test');

    expect(duration).toBe(3.0);

    jest.useRealTimers();
  });

  it('returns null when stopping a timer that was never started', () => {
    const duration = stopTimer('nonexistent');
    expect(duration).toBeNull();
  });

  it('reports running state correctly', () => {
    expect(isTimerRunning('test')).toBe(false);

    startTimer('test');
    expect(isTimerRunning('test')).toBe(true);

    stopTimer('test');
    expect(isTimerRunning('test')).toBe(false);
  });

  it('can cancel a timer without returning duration', () => {
    startTimer('test');
    expect(isTimerRunning('test')).toBe(true);

    cancelTimer('test');
    expect(isTimerRunning('test')).toBe(false);
    expect(stopTimer('test')).toBeNull();
  });

  it('supports multiple concurrent timers', () => {
    jest.useFakeTimers();

    startTimer('a');
    jest.advanceTimersByTime(1000);
    startTimer('b');
    jest.advanceTimersByTime(2000);

    const durationA = stopTimer('a');
    const durationB = stopTimer('b');

    expect(durationA).toBe(3.0);
    expect(durationB).toBe(2.0);

    jest.useRealTimers();
  });

  it('overwrites existing timer on re-start', () => {
    jest.useFakeTimers();

    startTimer('test');
    jest.advanceTimersByTime(5000);
    startTimer('test');
    jest.advanceTimersByTime(1000);

    const duration = stopTimer('test');
    expect(duration).toBe(1.0);

    jest.useRealTimers();
  });
});
