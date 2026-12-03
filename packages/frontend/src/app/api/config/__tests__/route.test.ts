/** @jest-environment node */
/**
 * Issue #323 Phase 2 — GET /api/config.
 *
 * Real staging guard (Basic-auth re-check), mocked configStore. Verifies: non-dev returns a
 * constant without touching DynamoDB or auth; dev requires Basic auth (Function-URL bypass);
 * a configStore failure is a fail-closed 503 (NOT a 0).
 */
import { createHash } from 'crypto';
import { buildJsonRequest, readJson, mockEnv } from '@/test-utils/apiRoute';

jest.mock('server-only', () => ({}));

const mockGetCutoff = jest.fn();
jest.mock('@/lib/dynamodb/configStore', () => ({ getNftMapCutoff: mockGetCutoff }));

const { GET } = require('@/app/api/config/route') as typeof import('@/app/api/config/route');

const AUTH = 'Basic dXNlcjpwYXNz';
const HASH = createHash('sha256').update(AUTH).digest('hex');
const URL = 'http://localhost/api/config';

const req = (headers: Record<string, string> = {}) =>
  buildJsonRequest('GET', URL, undefined, { headers });

describe('GET /api/config (Issue #323 Phase 2)', () => {
  let restore: Array<() => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    restore = [];
    mockGetCutoff.mockResolvedValue({ cutoffEpochSec: 111, revision: 2, updatedAt: 110 });
  });
  afterEach(() => {
    for (let i = restore.length - 1; i >= 0; i--) restore[i]();
  });

  it('production → constant {0,0,0}, no DynamoDB, no auth needed', async () => {
    restore.push(mockEnv({ STAGE: 'production' }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ cutoffEpochSec: 0, revision: 0, updatedAt: 0 });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockGetCutoff).not.toHaveBeenCalled();
  });

  it('STAGE unset (local dev) → constant {0,0,0}, no DynamoDB', async () => {
    restore.push(mockEnv({ STAGE: undefined }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ cutoffEpochSec: 0, revision: 0, updatedAt: 0 });
    expect(mockGetCutoff).not.toHaveBeenCalled();
  });

  it('dev + valid Basic auth → 200 cutoff', async () => {
    restore.push(mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH }));
    const res = await GET(req({ authorization: AUTH }));
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ cutoffEpochSec: 111, revision: 2, updatedAt: 110 });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('dev + missing Authorization → 404, no DynamoDB', async () => {
    restore.push(mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH }));
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(mockGetCutoff).not.toHaveBeenCalled();
  });

  it('dev + wrong Authorization → 404', async () => {
    restore.push(mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH }));
    const res = await GET(req({ authorization: 'Basic wrong' }));
    expect(res.status).toBe(404);
    expect(mockGetCutoff).not.toHaveBeenCalled();
  });

  it('dev + configStore throws → 503 (fail-closed, not 0)', async () => {
    restore.push(mockEnv({ STAGE: 'dev', STAGING_BASIC_AUTH_SHA256: HASH }));
    mockGetCutoff.mockRejectedValueOnce(new Error('boom'));
    const res = await GET(req({ authorization: AUTH }));
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
