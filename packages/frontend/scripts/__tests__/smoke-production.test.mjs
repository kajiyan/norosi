import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSiweMessage,
  getSetCookieList,
  parseAuthCookie,
  classifyVerify,
  classifySignature,
  classifyOg,
  isWellFormedSignature,
  isCompleteSignatureResponse,
  parsePngDimensions,
  hasPngIendTrailer,
  aggregateVerdict,
  retryAfterMs,
  redactUrls,
  fetchWithTimeout,
  summarize,
  SIWE_NONCE_RE,
} from '../smokeProductionLib.mjs';
import { runSmoke } from '../smoke-production.mjs';

// EIP-55 checksummed address + its (invalid) lowercase form.
const ADDR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const ADDR_LOWER = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';
const SIG = '0x' + 'a'.repeat(130);
const JWT = 'eyJ-FAKE-JWT-VALUE';
const NONCE = 'abcd1234efgh'; // SIWE nonce must be >= 8 alphanumeric chars

function headers(map = {}, { withGetSetCookie = true } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(map)) lower[k.toLowerCase()] = v;
  const h = {
    get: (k) => {
      const v = lower[k.toLowerCase()];
      return Array.isArray(v) ? v.join(', ') : (v ?? null);
    },
  };
  if (withGetSetCookie) {
    h.getSetCookie = () => {
      const v = lower['set-cookie'];
      return Array.isArray(v) ? v : v ? [v] : [];
    };
  }
  return h;
}
function jsonRes(status, body = {}, hdrs = {}) {
  return {
    status,
    headers: headers(hdrs),
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
// A complete-enough PNG: signature + IHDR chunk type + width/height + the IEND trailer.
// iend:false drops the trailer to simulate a truncated (header-only) body.
function pngRes(
  status,
  { width = 1200, height = 630, contentType = 'image/png', iend = true } = {},
) {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0); // signature
  head.write('IHDR', 12, 'ascii'); // first chunk type (bytes 12-15)
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  const buf = iend ? Buffer.concat([head, PNG_IEND]) : head;
  return {
    status,
    headers: headers({ 'content-type': contentType }),
    json: async () => ({}),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}
// Headers arrive (status readable) but the body read rejects with an AbortError —
// simulates a body-stall abort (the C3 timeout spans body consumption). extraHeaders lets a
// test attach e.g. a Set-Cookie that is available from headers independent of the body.
function bodyThrowsRes(status, extraHeaders = {}) {
  return {
    status,
    headers: headers({ 'content-type': 'application/json', ...extraHeaders }),
    json: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
    arrayBuffer: async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
  };
}
// 200 whose body is present but not valid JSON — res.json() throws a SyntaxError (an API
// contract regression: the real client's res.json() would throw too → unmintable).
function malformedJsonRes(status) {
  return {
    status,
    headers: headers({ 'content-type': 'application/json' }),
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON at position 0');
    },
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}
// 200 + image/png but a body too short to hold a full IHDR (PNG magic + a couple bytes).
function truncatedPngRes(status = 200) {
  const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  return {
    status,
    headers: headers({ 'content-type': 'image/png' }),
    json: async () => ({}),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}
function router(routes) {
  return async (url) => {
    const u = String(url);
    for (const [match, res] of routes)
      if (u.includes(match)) return typeof res === 'function' ? res(u) : res;
    throw new Error(`unrouted ${u}`);
  };
}

const ACCOUNT = { address: ADDR };
const ENV = {
  BASE_URL: 'https://norosi.xyz',
  CHAIN_ID: '137',
  SIWE_DOMAIN: 'norosi.xyz',
  SUBGRAPH_URL: 'https://gateway.example/sg',
  TOKEN_ID: undefined,
};
const signMessage = async () => SIG;
function capture() {
  const lines = [];
  return { log: { log: (m) => lines.push(String(m)) }, lines };
}
// Default fetchImpl to a throwing stub so a test that forgets to inject one fails
// loudly instead of silently hitting real production norosi.xyz. Every test overrides it.
const NO_FETCH = () => {
  throw new Error('test forgot to inject fetchImpl');
};
const baseArgs = (over) => ({
  account: ACCOUNT,
  signMessage,
  env: ENV,
  sleep: async () => {},
  fetchImpl: NO_FETCH,
  ...over,
});

// A complete /api/signature 200 body (mirrors signatureResponseSchema — the mint-required
// fields). isCompleteSignatureResponse checks the contract-call-critical subset.
const SIG_BODY = {
  signature: SIG,
  // H3 indices are 15 hex chars (h3Index regex in apiSchemas.ts).
  h3Values: {
    h3r6: '862830827ffffff',
    h3r8: '882830828bfffff',
    h3r10: '8a2830828b3ffff',
    h3r12: '8c2830828b3bfff',
  },
  computedColorIndex: 5,
  colorIndexSource: 'api',
  computedElevation: 40,
  elevationSource: 'gsi',
  scaledLatitude: '35681236',
  scaledLongitude: '139767125',
  scaledElevation: '40000',
  nonce: '1',
  deadline: '9999999999',
  timestamp: '2026-01-01T00:00:00Z',
  requestId: 'req-1',
};

const SET_COOKIE = `norosi_auth=${JWT}; Path=/; HttpOnly; Secure; SameSite=Strict`;
const okNonce = ['auth/nonce', jsonRes(200, { nonce: NONCE })];
const okVerify = ['auth/verify', jsonRes(200, { address: ADDR }, { 'set-cookie': SET_COOKIE })];
const okSig = ['api/signature', jsonRes(200, SIG_BODY)];
const okDiscovery = ['gateway.example/sg', jsonRes(200, { data: { tokens: [{ tokenId: '1' }] } })];

// ─── Pure helpers ─────────────────────────────────────────────────────────────

test('getSetCookieList: getSetCookie array, or get-only fallback', () => {
  assert.deepEqual(getSetCookieList(headers({ 'set-cookie': ['a=1', 'b=2'] })), ['a=1', 'b=2']);
  assert.deepEqual(
    getSetCookieList(headers({ 'set-cookie': 'a=1' }, { withGetSetCookie: false })),
    ['a=1'],
  );
  assert.deepEqual(getSetCookieList(headers({}, { withGetSetCookie: false })), []);
});

test('parseAuthCookie: extracts norosi_auth; attributes/multiple/missing', () => {
  assert.equal(parseAuthCookie([SET_COOKIE]), JWT);
  assert.equal(parseAuthCookie(['other=x; Path=/', SET_COOKIE]), JWT);
  assert.equal(parseAuthCookie(['other=x']), null);
  assert.equal(parseAuthCookie([]), null);
});

test('buildSiweMessage: contains fields; throws on lowercase address', () => {
  const msg = buildSiweMessage({
    address: ADDR,
    domain: 'norosi.xyz',
    uri: 'https://norosi.xyz',
    chainId: 137,
    nonce: NONCE,
    now: 1_700_000_000_000,
  });
  assert.match(msg, /norosi\.xyz wants you to sign in/);
  assert.match(msg, /Sign in with Ethereum to Norosi NFT Platform/);
  assert.match(msg, /Chain ID: 137/);
  assert.match(msg, new RegExp(`Nonce: ${NONCE}`));
  assert.throws(() =>
    buildSiweMessage({
      address: ADDR_LOWER,
      domain: 'norosi.xyz',
      uri: 'https://norosi.xyz',
      chainId: 137,
      nonce: NONCE,
      now: 1_700_000_000_000,
    }),
  );
});

test('classifyVerify: ok/auth-fail/nonce-store(soft)/nonce-other/transient', () => {
  assert.equal(classifyVerify(200, {}), 'ok');
  assert.equal(classifyVerify(401, { error: 'AUTHENTICATION_FAILED' }), 'auth-fail');
  assert.equal(
    classifyVerify(401, { error: 'NONCE_INVALID', message: 'Nonce store unavailable' }),
    'nonce-store',
  );
  assert.equal(
    classifyVerify(401, { error: 'NONCE_INVALID', message: 'Nonce already used' }),
    'nonce-other',
  );
  assert.equal(classifyVerify(503, {}), 'transient');
  assert.equal(classifyVerify(400, {}), 'fail');
});

test('classifySignature: 200/403/401/transient/fail', () => {
  assert.equal(classifySignature(200), 'pass');
  assert.equal(classifySignature(403), 'warmkey-fail');
  assert.equal(classifySignature(401), 'auth-fail');
  assert.equal(classifySignature(503), 'transient');
  assert.equal(classifySignature(400), 'fail');
});

test('classifyOg: pass/transient; 404 (selected token)/400/500/unexpected → hard', () => {
  assert.equal(classifyOg(200, 'image/png', true), 'pass');
  assert.equal(classifyOg(200, 'text/html', true), 'hard');
  assert.equal(classifyOg(200, 'image/png', false), 'hard');
  assert.equal(classifyOg(404, '', false), 'hard'); // selected token can't render (D3)
  assert.equal(classifyOg(503, '', false), 'transient');
  assert.equal(classifyOg(400, '', false), 'hard');
  assert.equal(classifyOg(418, '', false), 'hard');
});

test('isWellFormedSignature / retryAfterMs (capped) / redactUrls', () => {
  assert.equal(isWellFormedSignature(SIG), true);
  assert.equal(isWellFormedSignature('0xabc'), false);
  assert.equal(retryAfterMs('2'), 2000);
  assert.equal(retryAfterMs('999'), 5000); // capped at 5s
  assert.equal(retryAfterMs(undefined), 1000);
  assert.ok(!redactUrls('rpc https://polygon-mainnet.g.alchemy.com/v2/KEY x').includes('KEY'));
});

test('parsePngDimensions: needs sig + IHDR chunk type + dims', () => {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(1200, 16);
  buf.writeUInt32BE(630, 20);
  assert.deepEqual(parsePngDimensions(buf), { width: 1200, height: 630 });
  assert.equal(parsePngDimensions(Buffer.alloc(24)), null); // no signature/IHDR
  const noIhdr = Buffer.from(buf);
  noIhdr.write('XXXX', 12, 'ascii'); // first chunk isn't IHDR
  assert.equal(parsePngDimensions(noIhdr), null);
});

test('hasPngIendTrailer (G5)', () => {
  const complete = Buffer.concat([Buffer.alloc(24), PNG_IEND]);
  assert.equal(hasPngIendTrailer(complete), true);
  assert.equal(hasPngIendTrailer(Buffer.alloc(24)), false); // header only, no trailer
  assert.equal(hasPngIendTrailer(Buffer.alloc(4)), false);
});

test('aggregateVerdict: HARD→FAIL / signature PASS→PASS / else SKIP', () => {
  assert.equal(
    aggregateVerdict([
      { step: 'signature', result: 'PASS' },
      { step: 'og', result: 'SKIP' },
    ]),
    'PASS',
  );
  assert.equal(
    aggregateVerdict([
      { step: 'signature', result: 'PASS' },
      { step: 'og', result: 'HARD_FAIL' },
    ]),
    'FAIL',
  );
  assert.equal(aggregateVerdict([{ step: 'nonce', result: 'SOFT_SKIP' }]), 'SKIP');
});

// ─── runSmoke I/O (injected fetch / signMessage / sleep) ──────────────────────

test('happy path → verdict PASS, no cookie/JWT in output', async () => {
  const { log, lines } = capture();
  const fetchImpl = router([okNonce, okVerify, okSig, okDiscovery, ['api/og/', pngRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log }));
  assert.equal(verdict, 'PASS');
  assert.equal(results.find((r) => r.step === 'signature').result, 'PASS');
  assert.ok(!lines.join('\n').includes(JWT)); // JWT/cookie never logged
});

test('signature 403 → verdict FAIL (warm-key mismatch)', async () => {
  const { log, lines } = capture();
  const fetchImpl = router([
    okNonce,
    okVerify,
    ['api/signature', jsonRes(403, { error: 'AUTHENTICATION_FAILED' })],
    okDiscovery,
    ['api/og/', pngRes(200)],
  ]);
  const { verdict } = await runSmoke(baseArgs({ fetchImpl, log }));
  assert.equal(verdict, 'FAIL');
  assert.match(lines.join('\n'), /WARM-KEY MISMATCH/);
});

test('verify nonce-store-unavailable (401) → verdict SKIP (not FAIL)', async () => {
  const { log } = capture();
  const fetchImpl = router([
    okNonce,
    ['auth/verify', jsonRes(401, { error: 'NONCE_INVALID', message: 'Nonce store unavailable' })],
  ]);
  const { verdict } = await runSmoke(baseArgs({ fetchImpl, log }));
  assert.equal(verdict, 'SKIP');
});

test('verify 200 but no cookie → VERIFY_COOKIE_MISSING → FAIL', async () => {
  const { log, lines } = capture();
  const fetchImpl = router([okNonce, ['auth/verify', jsonRes(200, { address: ADDR })]]);
  const { verdict } = await runSmoke(baseArgs({ fetchImpl, log }));
  assert.equal(verdict, 'FAIL');
  assert.match(lines.join('\n'), /VERIFY_COOKIE_MISSING/);
});

test('signature 503 → one capped retry via injected sleep, then SKIP', async () => {
  const slept = [];
  const fetchImpl = router([
    okNonce,
    okVerify,
    ['api/signature', jsonRes(503, {}, { 'retry-after': '2' })],
  ]);
  const { verdict } = await runSmoke(
    baseArgs({ fetchImpl, log: capture().log, sleep: async (ms) => slept.push(ms) }),
  );
  assert.equal(verdict, 'SKIP');
  assert.deepEqual(slept, [2000]); // exactly one retry, capped value honored
});

test('signature PASS + OG SKIP (no token) → verdict PASS', async () => {
  const env = { ...ENV, SUBGRAPH_URL: undefined };
  const fetchImpl = router([okNonce, okVerify, okSig]);
  const { verdict } = await runSmoke(baseArgs({ fetchImpl, env, log: capture().log }));
  assert.equal(verdict, 'PASS');
});

test('OG discovery non-200 → OG SOFT_SKIP, core PASS', async () => {
  const fetchImpl = router([okNonce, okVerify, okSig, ['gateway.example/sg', jsonRes(403)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'PASS');
  assert.equal(results.find((r) => r.step === 'og').result, 'SOFT_SKIP');
});

test('OG 400 → HARD_FAIL (integration bug)', async () => {
  const fetchImpl = router([okNonce, okVerify, okSig, okDiscovery, ['api/og/', jsonRes(400)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});

test('signature network error → SOFT_SKIP (not FAIL)', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    [
      'api/signature',
      () => {
        throw new Error('ECONNRESET');
      },
    ],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'signature').result, 'SOFT_SKIP');
});

test('BASIC_AUTH → Authorization header on BASE_URL requests, not the subgraph', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    calls.push({ u, headers: opts?.headers || {} });
    if (u.includes('auth/nonce')) return jsonRes(200, { nonce: NONCE });
    if (u.includes('auth/verify'))
      return jsonRes(200, { address: ADDR }, { 'set-cookie': SET_COOKIE });
    if (u.includes('api/signature')) return jsonRes(200, SIG_BODY); // complete → PASS → OG (discovery) runs
    if (u.includes('gateway.example/sg')) return jsonRes(200, { data: { tokens: [] } });
    return jsonRes(404);
  };
  await runSmoke(baseArgs({ fetchImpl, env: { ...ENV, BASIC_AUTH: 'u:p' }, log: capture().log }));
  const expected = `Basic ${Buffer.from('u:p').toString('base64')}`;
  assert.equal(calls.find((c) => c.u.includes('auth/nonce')).headers.authorization, expected);
  assert.equal(
    calls.find((c) => c.u.includes('gateway.example/sg')).headers.authorization,
    undefined,
  );
});

// ─── nonce / verify failure branches through runSmoke ─────────────────────────

test('nonce empty body → HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([['auth/nonce', jsonRes(200, {})]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'HARD_FAIL');
});

test('nonce 503 → SOFT_SKIP → verdict SKIP', async () => {
  const fetchImpl = router([['auth/nonce', jsonRes(503)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'SOFT_SKIP');
});

test('nonce 500 → HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([['auth/nonce', jsonRes(500)]]);
  const { verdict } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
});

test('nonce network error → SOFT_SKIP → verdict SKIP', async () => {
  const fetchImpl = router([
    [
      'auth/nonce',
      () => {
        throw new Error('ECONNRESET');
      },
    ],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'SOFT_SKIP');
});

test('verify network error → SOFT_SKIP → verdict SKIP', async () => {
  const fetchImpl = router([
    okNonce,
    [
      'auth/verify',
      () => {
        throw new Error('ETIMEDOUT');
      },
    ],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'verify').result, 'SOFT_SKIP');
});

test('verify 401 AUTHENTICATION_FAILED → HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([
    okNonce,
    [
      'auth/verify',
      jsonRes(401, { error: 'AUTHENTICATION_FAILED', message: 'Authentication failed' }),
    ],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'verify').result, 'HARD_FAIL');
});

// ─── signature / OG genuine-bug branches through runSmoke ─────────────────────

test('signature 200 with malformed signature → HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    ['api/signature', jsonRes(200, { signature: '0xBAD' })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'signature').result, 'HARD_FAIL');
});

test('OG wrong dimensions (pngOk false) → OG HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    okSig,
    okDiscovery,
    ['api/og/', pngRes(200, { width: 800, height: 600 })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});

test('OG wrong content-type → OG HARD_FAIL → verdict FAIL', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    okSig,
    okDiscovery,
    ['api/og/', pngRes(200, { contentType: 'text/html' })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});

test('transient signature SOFT_SKIP does NOT let an OG bug red the deploy (regression)', async () => {
  // sig 503 → retry → SOFT_SKIP (core unprovable). Even though OG would 500, the
  // verdict must be SKIP, not FAIL — OG is gated on a signature PASS.
  const fetchImpl = router([
    okNonce,
    okVerify,
    ['api/signature', jsonRes(503)],
    okDiscovery,
    ['api/og/', jsonRes(500)],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'signature').result, 'SOFT_SKIP');
  assert.equal(
    results.find((r) => r.step === 'og'),
    undefined,
    'OG must be skipped entirely when the core did not PASS',
  );
});

test('client-side SIWE sign failure → SOFT_SKIP → verdict SKIP (not FAIL)', async () => {
  const fetchImpl = router([okNonce]);
  const badSign = async () => {
    throw new Error('signer offline 0xdeadbeef');
  };
  const { verdict, results } = await runSmoke(
    baseArgs({ fetchImpl, signMessage: badSign, log: capture().log }),
  );
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'siwe').result, 'SOFT_SKIP');
});

// ─── Codex review (PR #233) follow-ups ────────────────────────────────────────

test('isCompleteSignatureResponse mirrors signatureResponseSchema (C4/D2/D4)', () => {
  assert.equal(isCompleteSignatureResponse(SIG_BODY), true);
  assert.equal(isCompleteSignatureResponse(null), false);
  assert.equal(isCompleteSignatureResponse({ signature: SIG }), false); // signature-only
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, signature: '0xBAD' }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, deadline: undefined }), false);
  // D4: bigint strings must be DECIMAL (schema /^-?\d+$/), not hex; H3 = 15 hex chars.
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, nonce: '0x1' }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, scaledLatitude: 'NaN' }), false);
  assert.equal(
    isCompleteSignatureResponse({ ...SIG_BODY, h3Values: { ...SIG_BODY.h3Values, h3r6: 'x' } }),
    false,
  );
  // D2: computedColorIndex is on-chain (colorIndex) — omitted / out-of-range / non-int fails.
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, computedColorIndex: undefined }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, computedColorIndex: 14 }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, computedColorIndex: 5.5 }), false);
  // E2: source enums must match the schema's z.enum sets, not just be present strings.
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, colorIndexSource: undefined }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, colorIndexSource: 'fallback' }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, elevationSource: 'rpc' }), false);
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, colorIndexSource: 'cache' }), true); // valid alt
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, requestId: '' }), false);
  // F2: deadline must be comfortably in the future (contract reverts ExpiredSignature).
  const NOW = 1_700_000_000;
  assert.equal(isCompleteSignatureResponse(SIG_BODY, NOW), true); // 9999999999 >> now+30
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, deadline: '1' }, NOW), false); // past
  assert.equal(
    isCompleteSignatureResponse({ ...SIG_BODY, deadline: String(NOW + 10) }, NOW),
    false,
  ); // < now+30
  assert.equal(
    isCompleteSignatureResponse({ ...SIG_BODY, deadline: String(NOW + 300) }, NOW),
    true,
  ); // healthy
});

test('signature 200 missing mint-required fields → HARD_FAIL → verdict FAIL (C4)', async () => {
  // well-formed signature but no deadline/h3Values/scaled coords: prod "green" yet unmintable.
  const fetchImpl = router([
    okNonce,
    okVerify,
    ['api/signature', jsonRes(200, { signature: SIG })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'signature').result, 'HARD_FAIL');
});

test('parsePngDimensions returns null (no throw) on a truncated buffer (C2)', () => {
  const short = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  assert.equal(parsePngDimensions(short), null);
  assert.equal(parsePngDimensions(Buffer.alloc(0)), null);
});

test('OG 200 image/png with a truncated body → OG HARD_FAIL → verdict FAIL (C2)', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    okSig,
    okDiscovery,
    ['api/og/', truncatedPngRes(200)],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});

test('fetchWithTimeout arms an AbortSignal through the call (C3)', async () => {
  let seen;
  const res = await fetchWithTimeout(async (_url, opts) => {
    seen = opts.signal;
    return jsonRes(200, { ok: true });
  }, 'https://x/y');
  assert.ok(seen instanceof AbortSignal);
  assert.equal(seen.aborted, false);
  assert.equal(res.status, 200);
});

test('summarize: FAIL→error, SKIP→warning(steps), PASS→no annotation (C1)', () => {
  assert.equal(summarize('FAIL', []).level, 'error');
  const skip = summarize('SKIP', [
    { step: 'nonce', result: 'SOFT_SKIP' },
    { step: 'signature', result: 'PASS' },
  ]);
  assert.equal(skip.level, 'warning');
  assert.match(skip.message, /nonce/);
  assert.equal(summarize('PASS', []).level, null);
});

// ─── Codex review round 2 (PR #233) follow-ups ────────────────────────────────

test('nonce body-read timeout → SOFT_SKIP → verdict SKIP (D1)', async () => {
  const fetchImpl = router([['auth/nonce', bodyThrowsRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'SOFT_SKIP');
});

test('signature body-read timeout → SOFT_SKIP, not false HARD_FAIL (D1)', async () => {
  const fetchImpl = router([okNonce, okVerify, ['api/signature', bodyThrowsRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'signature').result, 'SOFT_SKIP');
});

test('OG 404 on a selected token → OG HARD_FAIL → verdict FAIL (D3)', async () => {
  const fetchImpl = router([okNonce, okVerify, okSig, okDiscovery, ['api/og/', jsonRes(404)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});

// ─── Codex review round 3 (PR #233) follow-ups ────────────────────────────────

test('verify body-read timeout → SOFT_SKIP, not false HARD_FAIL (E1)', async () => {
  const fetchImpl = router([okNonce, ['auth/verify', bodyThrowsRes(401)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'verify').result, 'SOFT_SKIP');
});

// ─── Codex review round 4 (PR #233) follow-ups ────────────────────────────────

test('signature 200 with malformed JSON body → HARD_FAIL → verdict FAIL (F1)', async () => {
  const fetchImpl = router([okNonce, okVerify, ['api/signature', malformedJsonRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'signature').result, 'HARD_FAIL');
});

test('nonce 200 with malformed JSON body → HARD_FAIL → verdict FAIL (F1 consistency)', async () => {
  const fetchImpl = router([['auth/nonce', malformedJsonRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'HARD_FAIL');
});

test('signature 200 with an expired deadline → HARD_FAIL → verdict FAIL (F2)', async () => {
  const expired = { ...SIG_BODY, deadline: String(1_700_000_000 - 100) };
  const fetchImpl = router([okNonce, okVerify, ['api/signature', jsonRes(200, expired)]]);
  // pin the clock so now()=1_700_000_000s; the deadline (now-100) is in the past.
  const args = baseArgs({ fetchImpl, now: () => 1_700_000_000 * 1000, log: capture().log });
  const { verdict, results } = await runSmoke(args);
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'signature').result, 'HARD_FAIL');
});

// ─── Codex review round 5 (PR #233) follow-ups ────────────────────────────────

test('verify 200 body ABORT (transient) → SOFT_SKIP → verdict SKIP (G3)', async () => {
  // The verify 200 body IS load-bearing (useSiweAuth awaits res.json()). A transient abort
  // is SOFT_SKIP (not PASS) — the round-4 "cookie-only PASS" was wrong.
  const fetchImpl = router([
    okNonce,
    ['auth/verify', bodyThrowsRes(200, { 'set-cookie': SET_COOKIE })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'verify').result, 'SOFT_SKIP');
});

test('verify 200 with malformed JSON body → HARD_FAIL → verdict FAIL (G3)', async () => {
  // A non-JSON 200 makes the real client authenticate() throw → mint aborts → unmintable.
  const fetchImpl = router([okNonce, ['auth/verify', malformedJsonRes(200)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'verify').result, 'HARD_FAIL');
});

test('verify hard non-200 (500/401) with non-JSON body → HARD_FAIL (G1)', async () => {
  for (const status of [500, 401]) {
    const fetchImpl = router([okNonce, ['auth/verify', malformedJsonRes(status)]]);
    const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
    assert.equal(verdict, 'FAIL', `status ${status}`);
    assert.equal(results.find((r) => r.step === 'verify').result, 'HARD_FAIL', `status ${status}`);
  }
});

test('verify transient 503 with non-JSON body → SOFT_SKIP (G1: status-first, body not read)', async () => {
  const fetchImpl = router([okNonce, ['auth/verify', malformedJsonRes(503)]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'SKIP');
  assert.equal(results.find((r) => r.step === 'verify').result, 'SOFT_SKIP');
});

test('nonce 200 with a SIWE-invalid nonce → HARD_FAIL → verdict FAIL (G2)', async () => {
  assert.equal(SIWE_NONCE_RE.test('abcd1234efgh'), true);
  assert.equal(SIWE_NONCE_RE.test('abc'), false); // too short
  assert.equal(SIWE_NONCE_RE.test('has-a-dash-12345'), false); // non-alphanumeric
  const fetchImpl = router([['auth/nonce', jsonRes(200, { nonce: 'has-a-dash-12345' })]]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'nonce').result, 'HARD_FAIL');
});

test('isCompleteSignatureResponse: negative nonce rejected, negative scaled coord allowed (G4)', () => {
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, nonce: '-1' }), false); // uint256
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, deadline: '-1' }), false); // uint256
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, scaledLatitude: '-35681236' }), true); // int256 (S)
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, scaledLongitude: '-139767125' }), true); // int256 (W)
  assert.equal(isCompleteSignatureResponse({ ...SIG_BODY, scaledElevation: '-5000' }), true); // below sea level
});

test('OG 200 valid header but no IEND trailer (truncated) → HARD_FAIL → verdict FAIL (G5)', async () => {
  const fetchImpl = router([
    okNonce,
    okVerify,
    okSig,
    okDiscovery,
    ['api/og/', pngRes(200, { iend: false })],
  ]);
  const { verdict, results } = await runSmoke(baseArgs({ fetchImpl, log: capture().log }));
  assert.equal(verdict, 'FAIL');
  assert.equal(results.find((r) => r.step === 'og').result, 'HARD_FAIL');
});
