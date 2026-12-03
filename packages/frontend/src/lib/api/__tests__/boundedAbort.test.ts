import { CLIENT_READ_REQUEST_TIMEOUT_MS, createBoundedAbortSignal } from '@/lib/api/boundedAbort';

describe('createBoundedAbortSignal', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('aborts at the bounded deadline', () => {
    const parent = new AbortController();
    const bounded = createBoundedAbortSignal(parent.signal, CLIENT_READ_REQUEST_TIMEOUT_MS);

    jest.advanceTimersByTime(CLIENT_READ_REQUEST_TIMEOUT_MS - 1);
    expect(bounded.signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(bounded.signal.aborted).toBe(true);

    bounded.cleanup();
  });

  it('propagates parent abort and cleanup is idempotent', () => {
    const parent = new AbortController();
    const bounded = createBoundedAbortSignal(parent.signal, CLIENT_READ_REQUEST_TIMEOUT_MS);

    parent.abort();
    expect(bounded.signal.aborted).toBe(true);

    bounded.cleanup();
    bounded.cleanup();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cleanup prevents a completed request from being aborted later', () => {
    const parent = new AbortController();
    const bounded = createBoundedAbortSignal(parent.signal, CLIENT_READ_REQUEST_TIMEOUT_MS);

    bounded.cleanup();
    jest.advanceTimersByTime(CLIENT_READ_REQUEST_TIMEOUT_MS);

    expect(bounded.signal.aborted).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
