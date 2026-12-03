/**
 * @jest-environment node
 */
/**
 * RL1b: rate-limit subjects reach Upstash only as keyed hashes. These tests run the real
 * policy → checkRateLimit → UpstashRateLimitStore path against an in-memory Redis that
 * records every command, so they check exactly what the store would receive.
 */
import { createHash, createHmac } from 'crypto';
import type { Redis } from '@upstash/redis';
import { UpstashRateLimitStore } from '@/lib/stores/upstash/UpstashRateLimitStore';
import {
  POLICY_DEFINITIONS,
  checkRateLimitPolicy,
  resolvePolicy,
  type PolicyId,
} from '../policies.server';

let mockStore: UpstashRateLimitStore;
jest.mock('@/lib/stores', () => ({ getRateLimitStore: () => mockStore }));
jest.mock('@/lib/observability/emfMetrics', () => ({ emitSharedStoreFailure: jest.fn() }));

const IP = '203.0.113.7';
const WALLET = '0x52908400098527886E0F7030069857D2E4169EE7';

/** INCR + PEXPIRE in memory, with the Lua script's `{count, pttl}` reply. */
function fakeRedis() {
  const counts = new Map<string, number>();
  const evalFn = jest.fn(async (_script: string, keys: string[], args: number[]) => {
    const count = (counts.get(keys[0]) ?? 0) + 1;
    counts.set(keys[0], count);
    return [count, args[1]];
  });
  return { redis: { eval: evalFn } as unknown as Redis, evalFn, counts };
}

let redis: ReturnType<typeof fakeRedis>;
const sentKeys = () => redis.evalFn.mock.calls.map(([, [key]]) => key);
const originalEnv = { ...process.env };

beforeEach(() => {
  redis = fakeRedis();
  mockStore = new UpstashRateLimitStore(redis.redis);
  process.env.STAGE = 'production';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...originalEnv };
  jest.restoreAllMocks();
});

const ids = Object.keys(POLICY_DEFINITIONS) as PolicyId[];

describe.each(['production', 'dev'] as const)('what reaches Redis under STAGE=%s', (stage) => {
  beforeEach(() => {
    process.env.STAGE = stage;
  });

  it.each(ids)('%s: a hashed key and the numeric limit/window, nothing raw', async (id) => {
    const subject = POLICY_DEFINITIONS[id].scope === 'wallet' ? WALLET : IP;
    await checkRateLimitPolicy(id, subject);

    const [[script, keys, args]] = redis.evalFn.mock.calls;
    const ns = stage === 'dev' ? 'dev:' : '';
    const prefix = POLICY_DEFINITIONS[id].keyPrefix;
    expect(keys).toEqual([expect.stringMatching(`^norosi:rl:${ns}v2:${prefix}[0-9a-f]{64}$`)]);
    const { max, windowMs } = resolvePolicy(stage, id);
    expect(args).toEqual([max, windowMs]);
    const wire = JSON.stringify([script, keys, args]).toLowerCase();
    expect(wire).not.toContain(IP);
    expect(wire).not.toContain(WALLET.toLowerCase().slice(2));
  });
});

it('one subject shares one bucket; other subjects, policies and stages never do', async () => {
  await checkRateLimitPolicy('WEATHER_IP', IP);
  await checkRateLimitPolicy('WEATHER_IP', IP);
  await checkRateLimitPolicy('WEATHER_IP', '203.0.113.8');
  await checkRateLimitPolicy('AUTH_NONCE_IP', IP);
  process.env.STAGE = 'dev';
  await checkRateLimitPolicy('WEATHER_IP', IP);

  const [first, again, ...others] = sentKeys();
  expect(again).toBe(first);
  expect(redis.counts.get(first)).toBe(2);
  // The hash itself differs, not just the prefix: it is bound to the stage and policy.
  const hashes = [first, ...others].map((key) => key.slice(-64));
  expect(new Set(hashes).size).toBe(4);
});

it('keys a wallet case-insensitively and different wallets apart', async () => {
  await checkRateLimitPolicy('SIGNATURE_WALLET', WALLET);
  await checkRateLimitPolicy('SIGNATURE_WALLET', WALLET.toLowerCase());
  await checkRateLimitPolicy('SIGNATURE_WALLET', `0x${WALLET.slice(2).toUpperCase()}`);
  await checkRateLimitPolicy('SIGNATURE_WALLET', `0x${'1'.repeat(40)}`);

  const keys = sentKeys();
  expect(new Set(keys.slice(0, 3)).size).toBe(1);
  expect(keys[3]).not.toBe(keys[0]);
});

it('keeps the limit, Retry-After and concurrent counting of one bucket', async () => {
  const { max } = resolvePolicy('production', 'SIGNAL_CREATE_IP');
  const results = await Promise.all(
    Array.from({ length: max + 3 }, () => checkRateLimitPolicy('SIGNAL_CREATE_IP', IP)),
  );

  expect(results.filter((r) => r.allowed)).toHaveLength(max);
  expect(results.filter((r) => !r.allowed)).toEqual(
    Array(3).fill(expect.objectContaining({ reason: 'limit-exceeded', retryAfter: 3600 })),
  );
  expect(new Set(sentKeys()).size).toBe(1);
});

it('still fails closed when Redis is unreachable', async () => {
  redis.evalFn.mockRejectedValueOnce(new Error('ECONNRESET'));
  await expect(checkRateLimitPolicy('WEATHER_IP', IP)).resolves.toMatchObject({
    allowed: false,
    remaining: 0,
    retryAfter: 60,
    reason: 'store-unavailable',
  });
});

it.each([
  ['missing', undefined],
  ['empty', ''],
  ['too short', 'x'.repeat(31)],
  ['whitespace only', ' '.repeat(32)],
  ['the placeholder', 'your-secret-key-here'],
])('blocks without contacting Redis when JWT_SECRET is %s', async (_, secret) => {
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;

  await expect(checkRateLimitPolicy('AUTH_VERIFY_WALLET', WALLET)).resolves.toMatchObject({
    allowed: false,
    remaining: 0,
    retryAfter: 60,
    reason: 'store-unavailable',
  });
  expect(redis.evalFn).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain(WALLET.slice(2));
});

it('hashes with a key of its own: same across instances, new per secret', async () => {
  await checkRateLimitPolicy('WEATHER_IP', IP);
  jest.resetModules();
  const freshInstance = await import('../policies.server');
  await freshInstance.checkRateLimitPolicy('WEATHER_IP', IP);
  process.env.JWT_SECRET = 'another-jest-only-secret-at-least-32-chars';
  await checkRateLimitPolicy('WEATHER_IP', IP);

  const [key, otherInstance, otherSecret] = sentKeys();
  expect(otherInstance).toBe(key);
  expect(otherSecret).not.toBe(key);

  // Not an unkeyed SHA-256, and not an HMAC under the JWT secret or the nonce key.
  const hash = key.slice(-64);
  const message = `production\0WEATHER_IP\0${IP}`;
  const jwtSecret = originalEnv.JWT_SECRET as string;
  const nonceKey = createHmac('sha256', jwtSecret).update('norosi-nonce-signing-v1').digest('hex');
  expect([
    createHash('sha256').update(IP).digest('hex'),
    createHash('sha256').update(message).digest('hex'),
    createHmac('sha256', jwtSecret).update(message).digest('hex'),
    createHmac('sha256', nonceKey).update(message).digest('hex'),
  ]).not.toContain(hash);
});
