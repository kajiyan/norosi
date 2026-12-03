/**
 * @jest-environment node
 */
import {
  rawGSIElevation,
  rawOpenMeteoElevation,
  rawElevationWithFallback,
  rawGSIElevationOnly,
} from '../serverFetchers';
import { ElevationServiceUnavailableError } from '@/lib/errors/ElevationAPIError';

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

function mockFetchResponse(body: unknown, status = 200): void {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('rawGSIElevation', () => {
  it('parses number-form elevation', async () => {
    mockFetchResponse({ elevation: 25.3, hsrc: '5m（レーザ）' });
    await expect(rawGSIElevation(35.66, 139.74)).resolves.toBe(25);
  });

  it('parses legacy string-form numeric', async () => {
    mockFetchResponse({ elevation: '25.3', hsrc: '5m（レーザ）' });
    await expect(rawGSIElevation(35.66, 139.74)).resolves.toBe(25);
  });

  it('throws on "-----" unavailable sentinel', async () => {
    mockFetchResponse({ elevation: '-----', hsrc: '-----' });
    await expect(rawGSIElevation(0, 0)).rejects.toThrow(/not available/);
  });

  it('throws on HTTP error status', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await expect(rawGSIElevation(35, 139)).rejects.toThrow(/GSI Elevation API error: 503/);
  });

  it('throws on invalid JSON shape', async () => {
    mockFetchResponse({ hsrc: '5m' });
    await expect(rawGSIElevation(35, 139)).rejects.toThrow(/Invalid GSI/);
  });

  it('throws on non-finite elevation value', async () => {
    mockFetchResponse({ elevation: 'not-a-number', hsrc: 'x' });
    await expect(rawGSIElevation(35, 139)).rejects.toThrow(/invalid elevation value/);
  });

  it('forwards AbortSignal', async () => {
    mockFetchResponse({ elevation: 0, hsrc: 'x' });
    const controller = new AbortController();
    await rawGSIElevation(0, 0, controller.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});

describe('rawOpenMeteoElevation', () => {
  it('parses elevation array', async () => {
    mockFetchResponse({ elevation: [42.5] });
    await expect(rawOpenMeteoElevation(35.66, 139.74)).resolves.toBe(43);
  });

  it('throws on malformed response', async () => {
    mockFetchResponse({});
    await expect(rawOpenMeteoElevation(35, 139)).rejects.toThrow(/missing or invalid/);
  });

  it('throws on HTTP error status', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    await expect(rawOpenMeteoElevation(35, 139)).rejects.toThrow(/500/);
  });

  it('forwards AbortSignal', async () => {
    mockFetchResponse({ elevation: [0] });
    const controller = new AbortController();
    await rawOpenMeteoElevation(0, 0, controller.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});

describe('rawElevationWithFallback', () => {
  it('returns gsi result on success', async () => {
    mockFetchResponse({ elevation: 25, hsrc: 'x' });
    await expect(rawElevationWithFallback(35, 139)).resolves.toEqual({
      elevation: 25,
      source: 'gsi',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to open-meteo when gsi fails', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ elevation: [42] }) });
    await expect(rawElevationWithFallback(35, 139)).resolves.toEqual({
      elevation: 42,
      source: 'open-meteo',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('throws ElevationServiceUnavailableError when both fail', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    await expect(rawElevationWithFallback(35, 139)).rejects.toBeInstanceOf(
      ElevationServiceUnavailableError,
    );
  });

  it('passes a fresh, non-aborted signal to Open-Meteo fallback (Codex PR #124 P2)', async () => {
    // Regression for the "shared aborted signal" bug: when GSI's signal
    // aborts (timeout or upstream hang), the fallback to Open-Meteo must
    // receive a brand-new signal instead of the aborted one.
    let gsiSignal: AbortSignal | undefined;
    let omSignal: AbortSignal | undefined;
    let omSignalAbortedAtCall = true;

    fetchMock.mockImplementationOnce(async (_url, opts) => {
      gsiSignal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      // Simulate GSI throwing AbortError as if its per-attempt budget fired.
      const err = new Error('GSI per-attempt timeout');
      err.name = 'AbortError';
      throw err;
    });

    fetchMock.mockImplementationOnce(async (_url, opts) => {
      omSignal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      omSignalAbortedAtCall = omSignal?.aborted ?? true;
      return { ok: true, status: 200, json: async () => ({ elevation: [42] }) };
    });

    const result = await rawElevationWithFallback(35, 139);

    expect(result).toEqual({ elevation: 42, source: 'open-meteo' });
    expect(gsiSignal).toBeDefined();
    expect(omSignal).toBeDefined();
    // The two attempts must use independent signal instances.
    expect(omSignal).not.toBe(gsiSignal);
    // Critical regression guard: Open-Meteo must see a NON-aborted signal.
    expect(omSignalAbortedAtCall).toBe(false);
  });

  it('does NOT fall back to Open-Meteo when the caller signal is pre-aborted', async () => {
    // Caller cancellation (e.g. client navigated away) must be respected:
    // we should not perform pointless network IO for a result no one wants.
    const callerController = new AbortController();
    callerController.abort();

    fetchMock.mockImplementationOnce(async (_url, opts) => {
      // The GSI fetch starts with an already-aborted combined signal.
      if ((opts as { signal?: AbortSignal } | undefined)?.signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      return { ok: true, status: 200, json: async () => ({ elevation: 1, hsrc: 'x' }) };
    });

    await expect(rawElevationWithFallback(35, 139, callerController.signal)).rejects.toBeInstanceOf(
      ElevationServiceUnavailableError,
    );

    // Critical: Open-Meteo must NOT have been called after explicit caller
    // cancellation — otherwise we'd burn upstream budget for a discarded
    // response.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('rawGSIElevationOnly', () => {
  it('returns gsi result on success', async () => {
    mockFetchResponse({ elevation: 25, hsrc: 'x' });
    await expect(rawGSIElevationOnly(35, 139)).resolves.toEqual({
      elevation: 25,
      source: 'gsi',
    });
  });

  it('returns 1.6m default on gsi failure (does NOT throw)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await expect(rawGSIElevationOnly(35, 139)).resolves.toEqual({
      elevation: 1.6,
      source: 'default',
    });
  });
});

describe('raw fetcher cache isolation', () => {
  it('does not import the in-process elevationCache module', () => {
    // Ensures the proxy route's L2 cache is the only cross-request cache —
    // accidentally pulling in ./cache or ./index here would re-introduce the
    // 0.02° dual-cache pitfall reviewed out of plan v2.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const source = fs.readFileSync(path.join(__dirname, '../serverFetchers.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]\.\/cache['"]/);
    expect(source).not.toMatch(/from\s+['"]\.\/index['"]/);
    // Strip comments before checking for code-level cache references so the
    // explanatory jsdoc above each fetcher does not trip this guard.
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/elevationCache/);
  });
});
