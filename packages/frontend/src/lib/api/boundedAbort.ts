export const CLIENT_READ_REQUEST_TIMEOUT_MS = 20_000;

export interface BoundedAbortSignal {
  signal: AbortSignal;
  cleanup: () => void;
}

/**
 * Combine an RTK thunk's lifecycle signal with a bounded client timeout.
 *
 * `AbortSignal.any()` is intentionally avoided so the recovery path works in
 * browsers that support AbortController but not the newer composition API.
 */
export function createBoundedAbortSignal(
  parentSignal: AbortSignal,
  timeoutMs: number,
): BoundedAbortSignal {
  const controller = new AbortController();
  const abort = () => controller.abort();

  if (parentSignal.aborted) {
    abort();
  } else {
    parentSignal.addEventListener('abort', abort, { once: true });
  }

  const timeoutId = setTimeout(abort, timeoutMs);
  let cleaned = false;

  return {
    signal: controller.signal,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timeoutId);
      parentSignal.removeEventListener('abort', abort);
    },
  };
}
