/** @jest-environment node */
/**
 * Issue #323 Phase 1 — POST /api/admin/signals-reset.
 *
 * Uses the REAL guard and REAL rate-limit wrapper (repo convention, apiRoute.ts L5:
 * mock the STORE, not checkRateLimit). Only the shared store, the wipe primitive,
 * and the EMF emitter are mocked. This verifies the security-critical path — the
 * route hands the real Authorization header to the guard — and the real 429/503
 * rate-limit contract.
 */
import { createHash } from 'crypto';
import {
  buildJsonRequest,
  readJson,
  applyDeterministicClientIdGuards,
  mockEnv,
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
} from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';

jest.mock('server-only', () => ({}));

const mockCheck = jest.fn();
jest.mock('@/lib/stores', () => ({ getRateLimitStore: () => ({ check: mockCheck }) }));
jest.mock('@/lib/observability/emfMetrics', () => ({ emitSharedStoreFailure: jest.fn() }));

const mockDeleteAllSignals = jest.fn();
jest.mock('@/lib/dynamodb/signalAdminStore', () => ({ deleteAllSignals: mockDeleteAllSignals }));

const { POST } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/app/api/admin/signals-reset/route') as typeof import('@/app/api/admin/signals-reset/route');

const AUTH = 'Basic dXNlcjpwYXNz';
const HASH = createHash('sha256').update(AUTH).digest('hex');
const URL = 'http://localhost/api/admin/signals-reset';
const GOOD = { authorization: AUTH, 'x-norosi-admin-action': 'signals-reset' };

const req = (headers: Record<string, string> = GOOD) =>
  buildJsonRequest('POST', URL, undefined, { headers });

describe('POST /api/admin/signals-reset (Issue #323 Phase 1)', () => {
  let restore: Array<() => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    restore = [
      applyDeterministicClientIdGuards(),
      mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH }),
    ];
    mockCheck.mockResolvedValue(ALLOWED_STORE);
    mockDeleteAllSignals.mockResolvedValue({ deleted: 5, done: true, scannedPages: 1 });
  });

  afterEach(() => {
    for (let i = restore.length - 1; i >= 0; i--) restore[i]();
  });

  it('dev + auth + CSRF + allowed → 200, wipes once, asserts rate-limit bucket', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ deleted: 5, done: true });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(mockDeleteAllSignals).toHaveBeenCalledTimes(1);
    expect(mockCheck).toHaveBeenCalledWith(
      rateLimitStoreKey('ADMIN_SIGNALS_RESET_IP', '127.0.0.1'),
      20,
      60000,
    );
  });

  it('missing Authorization → 404, nothing called', async () => {
    const res = await POST(req({ 'x-norosi-admin-action': 'signals-reset' }));
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockCheck).not.toHaveBeenCalled();
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('wrong Authorization → 404', async () => {
    const res = await POST(
      req({ authorization: 'Basic d3Jvbmc=', 'x-norosi-admin-action': 'signals-reset' }),
    );
    expect(res.status).toBe(404);
  });

  it('unconfigured expected hash → 404', async () => {
    restore.push(mockEnv({ STAGING_BASIC_AUTH_SHA256: '' }));
    const res = await POST(req());
    expect(res.status).toBe(404);
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('production (even with auth + CSRF) → 404', async () => {
    restore.push(mockEnv({ STAGE: 'production' }));
    const res = await POST(req());
    expect(res.status).toBe(404);
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('STAGE unset + NODE_ENV=test → 404', async () => {
    restore.push(mockEnv({ STAGE: undefined }));
    const res = await POST(req());
    expect(res.status).toBe(404);
  });

  it('auth ok but missing CSRF header → 400, nothing called', async () => {
    const res = await POST(req({ authorization: AUTH }));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockCheck).not.toHaveBeenCalled();
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('wrong CSRF header value → 400', async () => {
    const res = await POST(req({ authorization: AUTH, 'x-norosi-admin-action': 'nope' }));
    expect(res.status).toBe(400);
  });

  it('over rate limit → 429, wipe not called', async () => {
    mockCheck.mockResolvedValue(OVER_LIMIT_STORE);
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('store unavailable → real wrapper converts to 503, wipe not called', async () => {
    mockCheck.mockRejectedValue(new Error('store down'));
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockDeleteAllSignals).not.toHaveBeenCalled();
  });

  it('wipe throws → 500', async () => {
    mockDeleteAllSignals.mockRejectedValue(new Error('boom'));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('done:false is passed through (operator re-runs)', async () => {
    mockDeleteAllSignals.mockResolvedValue({ deleted: 200, done: false, scannedPages: 3 });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ deleted: 200, done: false });
  });

  it('passes the remaining shared budget (OP_BUDGET_MS minus elapsed) to the wipe', async () => {
    const T0 = 1_000_000;
    let nowVal = T0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowVal);
    // Simulate ~3s spent before the wipe (e.g. a slow rate-limit store call).
    mockCheck.mockImplementation(async () => {
      nowVal = T0 + 3_000;
      return ALLOWED_STORE;
    });
    try {
      await POST(req());
      expect(mockDeleteAllSignals).toHaveBeenCalledTimes(1);
      // 10_000 shared budget − 3_000 elapsed = 7_000 remaining.
      expect(mockDeleteAllSignals.mock.calls[0][0]).toEqual({ budgetMs: 7_000 });
    } finally {
      nowSpy.mockRestore();
    }
  });
});
