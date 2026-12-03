import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCaaRecord,
  evaluateCaa,
  validateProjectId,
  parentDomains,
  aggregateVerdict,
  summarize,
  maskProjectId,
  redactUrls,
  firstPresent,
} from '../preflightDomainLib.mjs';
import { runDomainPreflight } from '../preflight-domain.mjs';

// ── Fixtures ─────────────────────────────────────────────────────────────────
// The real live CAA RRset on norosi.xyz (12 records) — includes an Amazon `issue`.
const NOROSI_CAA = [
  '0 issue "pki.goog; cansignhttpexchanges=yes"',
  '0 issuewild "digicert.com; cansignhttpexchanges=yes"',
  '0 issue "comodoca.com"',
  '0 issue "ssl.com"',
  '0 issue "amazonaws.com"',
  '0 issuewild "comodoca.com"',
  '0 issue "letsencrypt.org"',
  '0 issuewild "amazonaws.com"',
  '0 issuewild "ssl.com"',
  '0 issue "digicert.com; cansignhttpexchanges=yes"',
  '0 issuewild "letsencrypt.org"',
  '0 issuewild "pki.goog; cansignhttpexchanges=yes"',
];
const GOOD_PROJECT_ID = '39f3dc0a2c604ec9885799f9fc5feb7c'; // 32 hex
const ACCOUNT_ID = '023e105f4ecef8ad9ca31a8372d0c353';
const TOKEN = 'cf-secret-token-value';

// ── Mock fetch plumbing ──────────────────────────────────────────────────────
function res(status, { json, text, headers = {} } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    status,
    headers: { get: (k) => lower[String(k).toLowerCase()] ?? null },
    json: async () => (typeof json === 'function' ? json() : (json ?? {})),
    text: async () => text ?? '',
  };
}
const dohRes = (dataStrings, status = 0) =>
  res(200, {
    json: {
      Status: status,
      Answer: dataStrings.map((d) => ({ name: 'x', type: 257, TTL: 300, data: d })),
    },
  });
const dohRawRes = (rawDatas) =>
  res(200, {
    json: { Status: 0, Answer: rawDatas.map((d) => ({ name: 'x', type: 257, TTL: 300, data: d })) },
  });
const dohEmpty = () => res(200, { json: { Status: 0 } });
const cfVerifyActive = () =>
  res(200, { json: { success: true, result: { id: 'x', status: 'active' } } });
const cfZone = (overrides = {}) =>
  res(200, {
    json: {
      success: true,
      result: [{ name: 'norosi.xyz', status: 'active', account: { id: ACCOUNT_ID }, ...overrides }],
    },
  });

/** Route a mock fetch by URL substring. A handler may be a response, a function, or an Error
 *  (thrown to simulate a network failure). Unrouted URLs throw (catch → SOFT_SKIP everywhere). */
function router(routes) {
  return async (url) => {
    const u = String(url);
    for (const [needle, handler] of routes) {
      if (u.includes(needle)) {
        const r = typeof handler === 'function' ? handler(u) : handler;
        if (r instanceof Error) throw r;
        return r;
      }
    }
    throw new Error(`unrouted: ${u}`);
  };
}
function capture() {
  const lines = [];
  const sink = (...a) => lines.push(a.map(String).join(' '));
  return { log: { log: sink, error: sink }, lines };
}
const find = (results, check) => results.find((r) => r.check === check);

// Default env: CAA + Reown present, Cloudflare not required (so a no-token run SOFT_SKIPs).
const baseEnv = (over = {}) => ({
  PREFLIGHT_DOMAIN: 'norosi.xyz',
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: GOOD_PROJECT_ID,
  ...over,
});
// A router with healthy CAA + Reown, so a test can focus on one check.
const healthyRoutes = () => [
  ['dns.google', dohRes(NOROSI_CAA)],
  ['cloudflare-dns.com', dohRes(NOROSI_CAA)],
  ['rpc.walletconnect.org', res(200, { json: { result: '0x1' } })],
  ['walletconnect.txt', res(200, { text: 'verify-code-123' })],
];

// ── Pure helpers: parseCaaRecord ─────────────────────────────────────────────
test('parseCaaRecord parses flags/tag/value and strips parameters', () => {
  assert.deepEqual(parseCaaRecord('0 issue "amazonaws.com"'), {
    flags: 0,
    tag: 'issue',
    value: 'amazonaws.com',
  });
  assert.deepEqual(parseCaaRecord('128 issue "ca.example.net"'), {
    flags: 128,
    tag: 'issue',
    value: 'ca.example.net',
  });
  assert.deepEqual(parseCaaRecord('0 issuewild "pki.goog; cansignhttpexchanges=yes"'), {
    flags: 0,
    tag: 'issuewild',
    value: 'pki.goog',
  });
});
test('parseCaaRecord returns null on non-presentation / raw-wire input (never throws)', () => {
  assert.equal(parseCaaRecord('\\# 05 0005 6973737565'), null);
  assert.equal(parseCaaRecord('garbage'), null);
  assert.equal(parseCaaRecord('999 issue "x"'), null); // flags out of range
  assert.equal(parseCaaRecord(''), null);
  assert.equal(parseCaaRecord(null), null);
});

// ── Pure helpers: evaluateCaa ────────────────────────────────────────────────
test('evaluateCaa: real norosi.xyz RRset authorizes Amazon → ok', () => {
  const recs = NOROSI_CAA.map(parseCaaRecord);
  assert.equal(evaluateCaa(recs).ok, true);
});
test('evaluateCaa: same RRset with all Amazon entries removed → HARD (not authorized)', () => {
  const recs = NOROSI_CAA.map(parseCaaRecord).filter((r) => r.value !== 'amazonaws.com');
  const out = evaluateCaa(recs);
  assert.equal(out.ok, false);
  assert.match(out.reason, /do not authorize an Amazon CA/);
});
test('evaluateCaa: no issue records → ok (no restriction)', () => {
  assert.equal(evaluateCaa([]).ok, true);
  // issuewild-only (no plain issue) still permits the non-wildcard apex cert.
  assert.equal(evaluateCaa([{ flags: 0, tag: 'issuewild', value: 'letsencrypt.org' }]).ok, true);
});
test('evaluateCaa: forbid-all `issue ";"` → HARD', () => {
  assert.equal(evaluateCaa([parseCaaRecord('0 issue ";"')]).ok, false);
});
test('evaluateCaa: critical unknown tag → HARD even with a valid Amazon issue present', () => {
  const recs = [
    { flags: 128, tag: 'unknown', value: 'x' },
    { flags: 0, tag: 'issue', value: 'amazonaws.com' },
  ];
  const out = evaluateCaa(recs);
  assert.equal(out.ok, false);
  assert.match(out.reason, /critical CAA record/);
});
test('evaluateCaa: critical flag on a RECOGNIZED tag (issue amazonaws) → ok', () => {
  assert.equal(evaluateCaa([{ flags: 128, tag: 'issue', value: 'amazonaws.com' }]).ok, true);
});

// ── Pure helpers: validateProjectId ──────────────────────────────────────────
test('validateProjectId: exactly 32 hex → ok; empty/dummy/typo/non-hex → fail', () => {
  assert.equal(validateProjectId(GOOD_PROJECT_ID).ok, true);
  assert.equal(validateProjectId(GOOD_PROJECT_ID.toUpperCase()).ok, true); // case-insensitive
  assert.equal(validateProjectId('').ok, false);
  assert.equal(validateProjectId('   ').ok, false);
  assert.equal(validateProjectId('dummy-project-id').ok, false);
  assert.equal(validateProjectId(GOOD_PROJECT_ID.slice(0, 31)).ok, false); // 31-char typo
  assert.equal(validateProjectId(GOOD_PROJECT_ID + 'a').ok, false); // 33-char typo
  assert.equal(validateProjectId('g'.repeat(32)).ok, false); // non-hex
});

// ── Pure helpers: parentDomains / aggregate / summarize / masks ───────────────
test('parentDomains climbs every parent to the TLD (RFC 8659, not stopping at registrable)', () => {
  assert.deepEqual(parentDomains('norosi.xyz'), ['norosi.xyz', 'xyz']);
  assert.deepEqual(parentDomains('stg.norosi.xyz'), ['stg.norosi.xyz', 'norosi.xyz', 'xyz']);
  assert.deepEqual(parentDomains('a.b.norosi.xyz'), [
    'a.b.norosi.xyz',
    'b.norosi.xyz',
    'norosi.xyz',
    'xyz',
  ]);
  assert.deepEqual(parentDomains('example.com'), ['example.com', 'com']);
  assert.deepEqual(parentDomains('localhost'), ['localhost']);
});
test('aggregateVerdict + summarize', () => {
  assert.equal(aggregateVerdict([{ result: 'PASS' }, { result: 'WARN' }]), 'PASS');
  assert.equal(aggregateVerdict([{ result: 'PASS' }, { result: 'HARD_FAIL' }]), 'FAIL');
  assert.equal(summarize('FAIL').level, 'error');
  assert.equal(summarize('PASS', [{ check: 'caa', result: 'SOFT_SKIP' }]).level, 'warning');
  assert.equal(summarize('PASS', [{ check: 'caa', result: 'PASS' }]).level, null);
});
test('maskProjectId / redactUrls never leak full secrets', () => {
  assert.equal(maskProjectId(GOOD_PROJECT_ID).includes(GOOD_PROJECT_ID), false);
  assert.match(redactUrls('failed https://x.com/api/KEY123 here'), /\[redacted-url\]/);
  assert.equal(redactUrls('failed https://x.com/api/KEY123').includes('KEY123'), false);
});

// ── Integration: runDomainPreflight ──────────────────────────────────────────
test('happy path: CAA pass + Cloudflare skip (no token) + Reown pass → PASS', async () => {
  const { log } = capture();
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router(healthyRoutes()),
    env: baseEnv(),
    log,
  });
  assert.equal(verdict, 'PASS');
  assert.equal(find(results, 'caa').result, 'PASS');
  assert.equal(find(results, 'cloudflare').result, 'SOFT_SKIP'); // no token, not required
  assert.equal(find(results, 'reown-projectid').result, 'PASS');
});

test('CAA: answers present but ALL unparseable → SOFT_SKIP, not PASS', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohRawRes(['\\# 05 0005 6973737565'])],
      ['cloudflare-dns.com', dohRawRes(['\\# 05 0005 6973737565'])],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'SOFT_SKIP');
  assert.equal(verdict, 'PASS'); // advisory, never blocks
});

test('CAA: no CAA Answer anywhere → PASS (no restriction)', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohEmpty()],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'PASS');
});

test('CAA: blocking RRset (no Amazon) → HARD_FAIL → verdict FAIL', async () => {
  const blocking = ['0 issue "letsencrypt.org"', '0 issue "digicert.com"'];
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohRes(blocking)],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'HARD_FAIL');
  assert.equal(verdict, 'FAIL');
});

test('CAA: dns.google throws → cloudflare-dns fallback resolves → PASS', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', new Error('ECONNRESET')],
      ['cloudflare-dns.com', dohRes(NOROSI_CAA)],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'PASS');
});

test('Cloudflare required: active token + visible zone + matching account → PASS', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'PASS');
  assert.equal(verdict, 'PASS');
});

test('Cloudflare required: account id read from CLOUDFLARE_DEFAULT_ACCOUNT_ID too', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_DEFAULT_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'PASS');
  assert.match(find(results, 'cloudflare').detail, /account matches/);
});

test('Cloudflare required: inactive token → HARD_FAIL', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', res(200, { json: { success: true, result: { status: 'disabled' } } })],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.equal(verdict, 'FAIL');
});

test('Cloudflare required: zones 403 (no Zone:Read) → HARD_FAIL', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', res(403, { json: { success: false, errors: [{ code: 9109 }] } })],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
});

test('Cloudflare required: account mismatch → HARD_FAIL', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone({ account: { id: 'someone-elses-account' } })],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /account mismatch/);
});

test('Cloudflare required: token unset → HARD_FAIL', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router(healthyRoutes()),
    env: baseEnv({ DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1' }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
});

test('Cloudflare required: zones 503 → SOFT_SKIP (transient, no false red)', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', res(503)],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'SOFT_SKIP');
  assert.equal(verdict, 'PASS');
});

test('Reown: empty projectId → HARD_FAIL, liveness not attempted', async () => {
  const calls = [];
  const fetchImpl = (url) => {
    calls.push(String(url));
    return router(healthyRoutes())(url);
  };
  const { verdict, results } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv({ NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: '' }),
    log: capture().log,
  });
  assert.equal(find(results, 'reown-projectid').result, 'HARD_FAIL');
  assert.equal(verdict, 'FAIL');
  assert.equal(
    calls.some((u) => u.includes('rpc.walletconnect.org')),
    false,
  );
});

test('Reown: dummy-project-id → HARD_FAIL', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router(healthyRoutes()),
    env: baseEnv({ NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: 'dummy-project-id' }),
    log: capture().log,
  });
  assert.equal(find(results, 'reown-projectid').result, 'HARD_FAIL');
});

test('Reown: escape-hatch downgrades a FORMAT miss to WARN but not empty/placeholder', async () => {
  const { results: r1 } = await runDomainPreflight({
    fetchImpl: router(healthyRoutes()),
    env: baseEnv({
      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: 'zz', // non-hex but not empty/dummy
      DOMAIN_PREFLIGHT_SKIP_PROJECTID_FORMAT: '1',
    }),
    log: capture().log,
  });
  assert.equal(find(r1, 'reown-projectid').result, 'WARN');

  const { results: r2 } = await runDomainPreflight({
    fetchImpl: router(healthyRoutes()),
    env: baseEnv({
      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: '',
      DOMAIN_PREFLIGHT_SKIP_PROJECTID_FORMAT: '1',
    }),
    log: capture().log,
  });
  assert.equal(find(r2, 'reown-projectid').result, 'HARD_FAIL'); // empty is never bypassed
});

test('secrets never leak: Cloudflare token + full projectId absent from all log lines', async () => {
  const { log, lines } = capture();
  await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log,
  });
  const joined = lines.join('\n');
  assert.equal(joined.includes(TOKEN), false);
  assert.equal(joined.includes(GOOD_PROJECT_ID), false); // masked everywhere
});

// ── Review round 2: false-PASS gaps (PR #238 Codex) ──────────────────────────
const dohServfail = () => res(200, { json: { Status: 2 } }); // SERVFAIL envelope, HTTP 200

test('firstPresent: first non-blank raw value (padding preserved), else empty', () => {
  assert.equal(firstPresent(undefined, '  abc  '), '  abc  ');
  assert.equal(firstPresent('', '   ', 'x'), 'x');
  assert.equal(firstPresent(null, undefined), '');
});

test('CAA: DoH SERVFAIL (Status 2) on both resolvers → SOFT_SKIP, not PASS', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohServfail()],
      ['cloudflare-dns.com', dohServfail()],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'SOFT_SKIP');
  assert.equal(verdict, 'PASS'); // advisory, never blocks
});

test('CAA: SERVFAIL on dns.google → cloudflare-dns fallback (NOERROR) resolves → PASS', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohServfail()],
      ['cloudflare-dns.com', dohRes(NOROSI_CAA)],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'PASS');
});

test('Cloudflare required: non-active (pending) zone → HARD_FAIL', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone({ status: 'pending' })],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /not active/);
  assert.equal(verdict, 'FAIL');
});

test('Cloudflare NOT required: pending zone → WARN (advisory, no block)', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone({ status: 'pending' })],
    ]),
    env: baseEnv({ CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'WARN');
  assert.equal(verdict, 'PASS');
});

test('Cloudflare required: account id unset → HARD_FAIL (cannot prove right account)', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()],
    ]),
    env: baseEnv({ DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1', CLOUDFLARE_API_TOKEN: TOKEN }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /unset in production/);
});

test('Cloudflare required: whitespace-padded token → HARD_FAIL before any API call', async () => {
  const calls = [];
  const fetchImpl = (url) => {
    calls.push(String(url));
    return router(healthyRoutes())(url);
  };
  const { results } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: `${TOKEN}\n`,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /whitespace/);
  assert.equal(
    calls.some((u) => u.includes('api.cloudflare.com')),
    false,
  );
});

test('Cloudflare required: whitespace-padded account id → HARD_FAIL', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()],
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_ACCOUNT_ID: `  ${ACCOUNT_ID}`,
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /whitespace/);
});

test('Reown: whitespace-padded projectId → HARD_FAIL, liveness not attempted', async () => {
  const calls = [];
  const fetchImpl = (url) => {
    calls.push(String(url));
    return router(healthyRoutes())(url);
  };
  const { verdict, results } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv({ NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: `${GOOD_PROJECT_ID}\n` }),
    log: capture().log,
  });
  assert.equal(find(results, 'reown-projectid').result, 'HARD_FAIL');
  assert.match(find(results, 'reown-projectid').detail, /whitespace/);
  assert.equal(verdict, 'FAIL');
  assert.equal(
    calls.some((u) => u.includes('rpc.walletconnect.org')),
    false,
  );
});

// ── Review round 3: false-PASS gaps (PR #238 Codex, commit cc28f07) ──────────
test('parseCaaRecord keeps hyphenated tags (RFC 8659 allows `-`)', () => {
  assert.deepEqual(parseCaaRecord('128 issue-future "x"'), {
    flags: 128,
    tag: 'issue-future',
    value: 'x',
  });
});

test('evaluateCaa: critical HYPHENATED unknown tag → HARD even with a valid Amazon issue', () => {
  const recs = [parseCaaRecord('0 issue "amazonaws.com"'), parseCaaRecord('128 some-policy "x"')];
  assert.ok(recs.every((r) => r !== null)); // the critical record is NOT dropped
  assert.equal(evaluateCaa(recs).ok, false);
});

test('CAA: critical hyphenated unknown tag over the wire → HARD_FAIL', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', dohRes(['0 issue "amazonaws.com"', '128 some-policy "x"'])],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'HARD_FAIL');
  assert.equal(verdict, 'FAIL');
});

test('CAA: DoH 200 with NO Status field → SOFT_SKIP, not PASS', async () => {
  const noStatus = () => res(200, { json: { Answer: [] } }); // malformed envelope (Status omitted)
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ['dns.google', noStatus()],
      ['cloudflare-dns.com', noStatus()],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'SOFT_SKIP');
});

test('CAA: ancestor CAA above the apex is honored (apex empty → climb to TLD)', async () => {
  // norosi.xyz NOERROR-empty (no CAA) → climb to "xyz", which blocks Amazon → HARD_FAIL.
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('rpc.walletconnect.org')) return res(200, { json: {} });
    if (u.includes('walletconnect.txt')) return res(404);
    if (u.includes('name=norosi.xyz')) return dohEmpty(); // apex: NOERROR, no Answer
    if (u.includes('name=xyz')) return dohRes(['0 issue "letsencrypt.org"']); // ancestor blocks Amazon
    throw new Error(`unrouted: ${u}`);
  };
  const { results, verdict } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'HARD_FAIL');
  assert.match(find(results, 'caa').detail, /^xyz:/); // evaluated at the ancestor
  assert.equal(verdict, 'FAIL');
});

test('Cloudflare required: account unset is HARD before a transient token-verify (deterministic first)', async () => {
  const calls = [];
  const fetchImpl = (url) => {
    calls.push(String(url));
    if (String(url).includes('api.cloudflare.com')) return res(503); // would SOFT_SKIP if reached
    return router(healthyRoutes())(url);
  };
  const { results } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv({ DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1', CLOUDFLARE_API_TOKEN: TOKEN }), // no account
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'HARD_FAIL');
  assert.match(find(results, 'cloudflare').detail, /unset in production/);
  assert.equal(
    calls.some((u) => u.includes('api.cloudflare.com')),
    false, // never hit the network — the deterministic config check fired first
  );
});

// ── Review round 4: partial-RRset / unreachable-descendant / account-var (PR #238 Codex, b91c673) ──
test('CAA: a parseable Amazon issue + one UNparseable record → SOFT_SKIP, not a subset PASS', async () => {
  const { verdict, results } = await runDomainPreflight({
    fetchImpl: router([
      // rawCount 2, but the 2nd record can't be represented → records.length 1 < rawCount 2.
      ['dns.google', dohRes(['0 issue "amazonaws.com"', 'a-record-the-parser-cannot-represent'])],
      ['rpc.walletconnect.org', res(200, { json: {} })],
      ['walletconnect.txt', res(404)],
    ]),
    env: baseEnv(),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'SOFT_SKIP'); // NOT PASS from the Amazon subset
  assert.match(find(results, 'caa').detail, /could not be parsed/);
  assert.equal(verdict, 'PASS'); // advisory, never blocks
});

test('CAA: unreachable more-specific name → ancestor PASS is downgraded to SOFT_SKIP', async () => {
  // PREFLIGHT_DOMAIN=stg.norosi.xyz: the child times out, the apex authorizes Amazon. The child
  // could hold the first (blocking) RRset, so the ancestor must NOT be trusted for a PASS.
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('rpc.walletconnect.org')) return res(200, { json: {} });
    if (u.includes('walletconnect.txt')) return res(404);
    if (u.includes('name=stg.norosi.xyz')) throw new Error('timeout'); // child unreachable
    if (u.includes('name=norosi.xyz')) return dohRes(NOROSI_CAA); // ancestor authorizes Amazon
    if (u.includes('name=xyz')) return dohEmpty();
    throw new Error(`unrouted: ${u}`);
  };
  const { verdict, results } = await runDomainPreflight({
    fetchImpl,
    env: baseEnv({ PREFLIGHT_DOMAIN: 'stg.norosi.xyz' }),
    log: capture().log,
  });
  assert.equal(find(results, 'caa').result, 'SOFT_SKIP');
  assert.match(find(results, 'caa').detail, /more-specific name below/);
  assert.equal(verdict, 'PASS');
});

test('Cloudflare: when both account vars are set, the deploy var (DEFAULT) is the one verified', async () => {
  const { results } = await runDomainPreflight({
    fetchImpl: router([
      ...healthyRoutes(),
      ['tokens/verify', cfVerifyActive()],
      ['zones?name', cfZone()], // zone.account.id === ACCOUNT_ID
    ]),
    env: baseEnv({
      DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE: '1',
      CLOUDFLARE_API_TOKEN: TOKEN,
      CLOUDFLARE_DEFAULT_ACCOUNT_ID: ACCOUNT_ID, // the deploy var → matches the zone
      CLOUDFLARE_ACCOUNT_ID: 'stale-alias-account', // would mismatch if (wrongly) preferred
    }),
    log: capture().log,
  });
  assert.equal(find(results, 'cloudflare').result, 'PASS');
  assert.match(find(results, 'cloudflare').detail, /account matches/);
});
