/** @jest-environment node */
import { fetchOpenMeteo } from '../openMeteoFetch';

jest.mock('server-only', () => ({}));

const url = new URL('https://api.open-meteo.com/v1/forecast?latitude=35.68&longitude=139.76');

// A connection that never answers: it ends only when its signal does (open-meteo#2329).
function hang(_input: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
  });
}

// A live server that answers after `ms`.
function answerAfter(ms: number, response = new Response('{}')) {
  return (_input: unknown, init?: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(response), ms);
      init!.signal!.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(init!.signal!.reason);
      });
    });
}

// A connection that fails after `ms` (a connect timeout, say).
function failAfter(ms: number, error: Error) {
  return (_input: unknown, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(error), ms);
      init!.signal!.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(init!.signal!.reason);
      });
    });
}

const signalsOf = (fetchMock: jest.SpyInstance) =>
  fetchMock.mock.calls.map(([, init]) => (init as RequestInit).signal!);

describe('fetchOpenMeteo', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('uses one connection when Open-Meteo answers in 2 s', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(answerAfter(2_000));

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(2_000);

    await expect(result).resolves.toBeInstanceOf(Response);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('opens a second connection beside one that has not answered in 2.5 s, and uses its answer', async () => {
    const answer = new Response('{}');
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(hang)
      .mockImplementationOnce(answerAfter(500, answer));

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(2_499);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toBe(answer);
    const [hung, winner] = signalsOf(fetchMock);
    expect(hung.aborted).toBe(true);
    // Nothing aborts the winner later: its body is read after this returns.
    expect(winner.aborted).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    // The log names the endpoint, never the coordinates in the query.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('35.68');
  });

  it('still waits for a slow answer: one at 3 s wins inside a 7 s budget', async () => {
    const answer = new Response('{}');
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(answerAfter(3_000, answer))
      .mockImplementation(hang);
    const caller = new AbortController();
    const budget = setTimeout(() => caller.abort(), 7_000);

    const result = fetchOpenMeteo(url, caller.signal);
    await jest.advanceTimersByTimeAsync(3_000);

    await expect(result).resolves.toBe(answer);
    const [slow, extra] = signalsOf(fetchMock);
    expect(slow.aborted).toBe(false);
    expect(extra.aborted).toBe(true);
    clearTimeout(budget);
  });

  it('waits for a slow connection when the others fail fast', async () => {
    const answer = new Response('{}');
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(answerAfter(4_000, answer))
      .mockRejectedValue(reset);

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(2_500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1_500);

    await expect(result).resolves.toBe(answer);
  });

  it('opens three connections at most and keeps them until the caller gives up', async () => {
    const caller = new AbortController();
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(hang);
    let settled = false;
    const result = fetchOpenMeteo(url, caller.signal).finally(() => (settled = true));
    const rejected = expect(result).rejects.toBeDefined();

    await jest.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(settled).toBe(false);

    caller.abort();
    await rejected;
    expect(signalsOf(fetchMock).every((signal) => signal.aborted)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('opens no further connection once the caller has given up', async () => {
    const caller = new AbortController();
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(hang);

    const result = fetchOpenMeteo(url, caller.signal);
    caller.abort();

    await expect(result).rejects.toBeDefined();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tries the next connection at once after a fast failure, and fails after the third', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(reset);

    await expect(fetchOpenMeteo(url, new AbortController().signal)).rejects.toBe(reset);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      '[open-meteo] trying another connection',
      expect.objectContaining({ path: '/v1/forecast', reason: 'ECONNRESET' }),
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('takes an HTTP error as the answer instead of asking again', async () => {
    const tooMany = new Response('', { status: 429 });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(tooMany);

    await expect(fetchOpenMeteo(url, new AbortController().signal)).resolves.toBe(tooMany);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not let an HTTP error on an extra connection cut a slow one that answers', async () => {
    const answer = new Response('{}');
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(answerAfter(6_000, answer))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockImplementation(hang);

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(6_000);

    await expect(result).resolves.toBe(answer);
    // No third connection at 5 s: an error is an answer, so asking more only adds load.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signalsOf(fetchMock)[1].aborted).toBe(true);
  });

  it('returns an HTTP error from the first connection at once, without waiting for a later one', async () => {
    const unavailable = new Response('', { status: 503 });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(answerAfter(3_000, unavailable))
      .mockImplementation(hang);

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(3_000);

    // As a single request would have: the hedge opened at 2.5 s is not waited for.
    await expect(result).resolves.toBe(unavailable);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signalsOf(fetchMock)[1].aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('returns a kept HTTP error, not the abort, when the caller gives up', async () => {
    const unavailable = new Response('', { status: 503 });
    jest.spyOn(global, 'fetch').mockImplementationOnce(hang).mockResolvedValueOnce(unavailable);
    const caller = new AbortController();

    const result = fetchOpenMeteo(url, caller.signal);
    await jest.advanceTimersByTimeAsync(2_500); // the second connection answers 503: kept
    caller.abort();

    await expect(result).resolves.toBe(unavailable);
  });

  it('returns the kept error when the caller gives up while two earlier connections hang', async () => {
    const unavailable = new Response('', { status: 503 });
    jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(hang)
      .mockImplementationOnce(hang)
      .mockResolvedValueOnce(unavailable);
    const caller = new AbortController();

    const result = fetchOpenMeteo(url, caller.signal);
    await jest.advanceTimersByTimeAsync(5_000); // the third connection answers 503: kept
    caller.abort();

    await expect(result).resolves.toBe(unavailable);
  });

  it('returns a kept HTTP error once no other connection can answer', async () => {
    const unavailable = new Response('', { status: 503 });
    const timeout = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
    });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(failAfter(4_000, timeout))
      .mockResolvedValueOnce(unavailable);

    const result = fetchOpenMeteo(url, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(4_000);

    await expect(result).resolves.toBe(unavailable);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });
});
