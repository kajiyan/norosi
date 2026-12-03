import 'server-only';

// A healthy answer takes 0.7–1.3 s from Tokyo on a new connection (measured 2026-11-18).
const ATTEMPT_MS = 2_500;
const ATTEMPTS = 3;

/**
 * Some new connections to the Open-Meteo server that DNS gives Japan hang at TCP connect or the
 * TLS handshake until the caller gives up (open-meteo/open-meteo#2329, since 2026-11-13). DNS
 * from Japan, AWS Tokyo included, returns only that server (51.81.167.44, TTL 30 min), so another
 * connection reaches the same server: that helps while some connections get through (1 in 4 on
 * 2026-11-18), and the lookup still fails while all of them hang.
 *
 * So when an attempt has not answered in ATTEMPT_MS, or has failed, another connection is opened
 * beside it (ATTEMPTS in all). No attempt is cut: an Open-Meteo that is merely slow is waited for
 * as long as before. The first ok response wins and the other attempts are aborted. An HTTP error
 * (429, 5xx) is an answer as well, so no further connection is opened after one. It is returned
 * at once unless an EARLIER attempt is still pending: that one may yet answer ok, as it would
 * have with a single request, so the error is kept until it settles. The caller's signal still
 * ends every attempt; a kept error is then what is returned, rather than the abort.
 */
export function fetchOpenMeteo(url: URL, signal?: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const attempts: { controller: AbortController; done: boolean }[] = [];
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held: { res: Response; index: number } | undefined;

    const earlierPending = (index: number) => attempts.slice(0, index).some((a) => !a.done);

    const settle = (winner?: number) => {
      settled = true;
      clearTimeout(timer);
      attempts.forEach((attempt, i) => {
        if (i !== winner) attempt.controller.abort();
      });
    };

    const start = (reason?: string) => {
      clearTimeout(timer);
      if (reason) {
        // The path only: the query carries the coordinates.
        console.warn('[open-meteo] trying another connection', {
          path: url.pathname,
          attempt: attempts.length + 1,
          reason,
        });
      }
      const index = attempts.length;
      const attempt = { controller: new AbortController(), done: false };
      attempts.push(attempt);
      if (attempts.length < ATTEMPTS) {
        timer = setTimeout(() => start(`no answer in ${ATTEMPT_MS} ms`), ATTEMPT_MS);
      }
      const attemptSignal = attempt.controller.signal;
      fetch(url, {
        signal: signal ? AbortSignal.any([signal, attemptSignal]) : attemptSignal,
      }).then(
        (res) => {
          attempt.done = true;
          if (settled) return;
          if (!res.ok && earlierPending(index)) {
            held ??= { res, index };
            clearTimeout(timer);
            return;
          }
          settle(index);
          resolve(res);
        },
        (error: unknown) => {
          attempt.done = true;
          if (settled) return;
          if (held && (signal?.aborted || !earlierPending(held.index))) {
            settle(held.index);
            resolve(held.res);
          } else if (signal?.aborted) {
            settle();
            reject(error);
          } else if (held) {
            // An earlier attempt is still pending: keep waiting for it.
          } else if (attempts.length < ATTEMPTS) {
            start(errorCode(error));
          } else if (attempts.every((a) => a.done)) {
            settle();
            reject(error);
          }
        },
      );
    };

    start();
  });
}

// undici puts the reason in `cause` (UND_ERR_CONNECT_TIMEOUT, ECONNRESET, ...). Never the message:
// it can carry the URL, and with it the coordinates.
function errorCode(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (typeof code === 'string') return code;
  return error instanceof Error ? error.name : 'unknown';
}
