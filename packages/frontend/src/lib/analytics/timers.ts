/**
 * Performance.now() based timing utility.
 *
 * Manages timer state outside React (no re-renders).
 * Used by useTimingTracker hook for view duration measurement.
 */

const timers = new Map<string, number>();

/**
 * Start a named timer. Overwrites any existing timer with the same key.
 */
export function startTimer(key: string): void {
  timers.set(key, performance.now());
}

/**
 * Stop a named timer and return the elapsed duration in seconds.
 * Returns null if the timer was never started.
 * Rounds to 1 decimal place (e.g., 12.3 seconds).
 */
export function stopTimer(key: string): number | null {
  const startTime = timers.get(key);
  if (startTime === undefined) return null;

  timers.delete(key);
  const durationMs = performance.now() - startTime;
  return Math.round(durationMs / 100) / 10;
}

/**
 * Check if a timer is currently running.
 */
export function isTimerRunning(key: string): boolean {
  return timers.has(key);
}

/**
 * Cancel a timer without reporting.
 */
export function cancelTimer(key: string): void {
  timers.delete(key);
}
