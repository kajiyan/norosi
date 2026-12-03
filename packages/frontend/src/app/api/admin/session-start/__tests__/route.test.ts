/** @jest-environment node */
/**
 * Issue #323 Phase 2 — POST /api/admin/session-start.
 *
 * Real guard + real rate-limit wrapper (mock the STORE, not checkRateLimit). viem and
 * configStore are mocked so the chain-clock cutoff and the CAS write are scripted. Verifies
 * the full error contract: 404/400/409/503/500 and the wrong-chain fail-closed (no write).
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

// NOTE: the route verifies the RPC's chain against the FIXED `polygonAmoyChain.id` (80002) from
// chainUtils — NOT the env-derived chain — so no chainUtils mock is needed. chainUtils and
// 'viem/chains' are left un-mocked, while 'viem' (createPublicClient/http) is mocked below.
const mockGetChainId = jest.fn();
const mockGetBlock = jest.fn();
jest.mock('viem', () => ({
  createPublicClient: () => ({ getChainId: mockGetChainId, getBlock: mockGetBlock }),
  http: () => ({}),
}));

const mockSetCutoff = jest.fn();
const MockCutoffConflict = class extends Error {
  constructor() {
    super('conflict');
    this.name = 'CutoffRevisionConflictError';
  }
};
jest.mock('@/lib/dynamodb/configStore', () => ({
  setNftMapCutoff: mockSetCutoff,
  CutoffRevisionConflictError: MockCutoffConflict,
}));

const { POST } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/app/api/admin/session-start/route') as typeof import('@/app/api/admin/session-start/route');

const AUTH = 'Basic dXNlcjpwYXNz';
const HASH = createHash('sha256').update(AUTH).digest('hex');
const URL = 'http://localhost/api/admin/session-start';
const GOOD = { authorization: AUTH, 'x-norosi-admin-action': 'session-start' };

const req = (body: unknown = { expectedRevision: 0 }, headers: Record<string, string> = GOOD) =>
  buildJsonRequest('POST', URL, body, { headers });

describe('POST /api/admin/session-start (Issue #323 Phase 2)', () => {
  let restore: Array<() => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    restore = [
      applyDeterministicClientIdGuards(),
      mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH, RPC_URL: 'http://rpc.local' }),
    ];
    mockCheck.mockResolvedValue(ALLOWED_STORE);
    mockGetChainId.mockResolvedValue(80002);
    mockGetBlock.mockResolvedValue({ timestamp: BigInt(1000) });
    mockSetCutoff.mockResolvedValue({ cutoffEpochSec: 1001, revision: 1, updatedAt: 1001 });
  });
  afterEach(() => {
    for (let i = restore.length - 1; i >= 0; i--) restore[i]();
  });

  it('valid → 200, cutoff = latest block timestamp + 1', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ cutoffEpochSec: 1001, revision: 1, updatedAt: 1001 });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(mockSetCutoff).toHaveBeenCalledWith(1001, 0);
    expect(mockCheck).toHaveBeenCalledWith(
      rateLimitStoreKey('ADMIN_SESSION_START_IP', '127.0.0.1'),
      20,
      60000,
    );
  });

  it('production → 404 even with valid auth + CSRF', async () => {
    restore.push(mockEnv({ STAGE: 'production' }));
    const res = await POST(req());
    expect(res.status).toBe(404);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('wrong Authorization → 404', async () => {
    const res = await POST(req({ expectedRevision: 0 }, { ...GOOD, authorization: 'Basic wrong' }));
    expect(res.status).toBe(404);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('missing CSRF header → 400', async () => {
    const res = await POST(req({ expectedRevision: 0 }, { authorization: AUTH }));
    expect(res.status).toBe(400);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it.each([[undefined], [-1], [1.5], ['3']])(
    'invalid expectedRevision %p → 400, no write',
    async (value) => {
      const res = await POST(req({ expectedRevision: value }));
      expect(res.status).toBe(400);
      expect(mockSetCutoff).not.toHaveBeenCalled();
    },
  );

  it('wrong chain (getChainId != 80002) → 503, no write', async () => {
    mockGetChainId.mockResolvedValueOnce(137);
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('RPC getBlock failure → 503, no write', async () => {
    mockGetBlock.mockRejectedValueOnce(new Error('rpc down'));
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('missing RPC_URL → 503, no write', async () => {
    restore.push(mockEnv({ RPC_URL: undefined }));
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('revision conflict → 409 (cutoff not advanced by caller)', async () => {
    mockSetCutoff.mockRejectedValueOnce(new MockCutoffConflict());
    const res = await POST(req());
    expect(res.status).toBe(409);
  });

  it('config store unavailable → 503', async () => {
    mockSetCutoff.mockRejectedValueOnce(
      Object.assign(new Error('unavailable'), { name: 'ServiceUnavailable' }),
    );
    const res = await POST(req());
    expect(res.status).toBe(503);
  });

  it('DynamoDB ResourceNotFoundException (table missing / link drift) → 503', async () => {
    mockSetCutoff.mockRejectedValueOnce(
      Object.assign(new Error('no table'), { name: 'ResourceNotFoundException' }),
    );
    const res = await POST(req());
    expect(res.status).toBe(503);
  });

  it('AccessDeniedException (IAM misconfig) → 503', async () => {
    mockSetCutoff.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'AccessDeniedException' }),
    );
    const res = await POST(req());
    expect(res.status).toBe(503);
  });

  it('rate limited → 429, no chain read / no write', async () => {
    mockCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(mockGetBlock).not.toHaveBeenCalled();
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });

  it('malformed allowed quota → 503 before chain read / write', async () => {
    // ADMIN_SESSION_START_IP is capped at 20. An allowed request has already
    // consumed one slot, so remaining=20 is impossible and must fail closed.
    mockCheck.mockResolvedValueOnce({ allowed: true, remaining: 20 });

    const res = await POST(req());

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(mockGetChainId).not.toHaveBeenCalled();
    expect(mockGetBlock).not.toHaveBeenCalled();
    expect(mockSetCutoff).not.toHaveBeenCalled();
  });
});
