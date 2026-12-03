#!/usr/bin/env node
// Production smoke (Issue #227): SIWE login → side-effect-free /api/signature → /api/og.
//
//   node scripts/smoke-production.mjs
//
// CORE value: a 403 from /api/signature is the authoritative warm-key mismatch
// (SIGNER_PRIVATE_KEY != on-chain authorizedSigner — the #153 "#1 launch failure
// mode") caught end-to-end. /api/signature is side-effect-free (returns a signature,
// no mint). The smoke wallet needs no funds and is not allowlisted.
//
// Verdict: any HARD_FAIL → FAIL (exit 1); else a signature PASS → PASS; else SKIP
// (exit 0 + warning). Transient infra (RPC/Upstash/gateway 503/429/timeout,
// nonce-store-unavailable, OG-transient) is SOFT_SKIP — never reds the deploy. OG is
// auxiliary and only HARD_FAILs on a genuine OG bug (400/500/bad-PNG).
//
// SECURITY: the wallet key and the norosi_auth JWT cookie are never logged; errors
// run through redactUrls(); BASE_URL is normalized to its origin.

import { privateKeyToAccount } from 'viem/accounts';
import { pathToFileURL } from 'node:url';
import {
  PRIVATE_KEY_RE,
  SIWE_NONCE_RE,
  SAMPLE,
  buildSiweMessage,
  getSetCookieList,
  parseAuthCookie,
  classifyVerify,
  classifySignature,
  classifyOg,
  isCompleteSignatureResponse,
  parsePngDimensions,
  hasPngIendTrailer,
  aggregateVerdict,
  retryAfterMs,
  fetchWithTimeout,
  redactUrls,
  maskAddr,
  summarize,
} from './smokeProductionLib.mjs';

const DISCOVERY_QUERY = '{ tokens(first: 1, orderBy: tokenId, orderDirection: asc) { tokenId } }';

/**
 * Injectable core. Tests pass fetchImpl / signMessage / account / sleep / now. Returns
 * { results, verdict } and never throws a secret-bearing error.
 */
export async function runSmoke({
  fetchImpl = globalThis.fetch,
  signMessage,
  account,
  env,
  log = console,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const base = env.BASE_URL;
  const results = [];
  const add = (step, result, detail) =>
    results.push({ step, result, ...(detail ? { detail } : {}) });

  // Optional HTTP Basic Auth (staging stg.norosi.xyz is gated by BASIC_AUTH_CREDENTIALS;
  // prod is not). Applied only to BASE_URL requests, NOT the subgraph (different host).
  const authHeaders = env.BASIC_AUTH
    ? { authorization: `Basic ${Buffer.from(env.BASIC_AUTH).toString('base64')}` }
    : {};
  const get = (path) =>
    fetchWithTimeout(fetchImpl, `${base}${path}`, { headers: { ...authHeaders } });
  const post = (path, body, headers) =>
    fetchWithTimeout(fetchImpl, `${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders, ...(headers || {}) },
      body: JSON.stringify(body),
    });

  const finish = () => {
    const verdict = aggregateVerdict(results);
    for (const r of results) log.log(`  [${r.result}] ${r.step}${r.detail ? `: ${r.detail}` : ''}`);
    log.log(`verdict: ${verdict}`);
    return { results, verdict };
  };

  // 1. nonce
  let nonce;
  try {
    const res = await get('/api/auth/nonce');
    if (res.status !== 200) {
      add(
        'nonce',
        res.status === 429 || res.status === 503 ? 'SOFT_SKIP' : 'HARD_FAIL',
        `HTTP ${res.status}`,
      );
      return finish();
    }
    // Distinguish a transient body abort/timeout (→ SOFT_SKIP) from a malformed JSON body
    // (SyntaxError → HARD_FAIL): a non-JSON 200 from /api/auth/nonce breaks every client
    // login (its own res.json() would throw) — an auth-pipeline hard-down worth reddening,
    // not a quiet skip. A valid but empty {} still resolves → 'empty nonce' HARD_FAIL.
    let body;
    try {
      body = await res.json();
    } catch (e) {
      if (e instanceof SyntaxError) {
        add('nonce', 'HARD_FAIL', 'nonce 200 returned non-JSON body — login pipeline broken');
      } else {
        add('nonce', 'SOFT_SKIP', 'body read timeout/network');
      }
      return finish();
    }
    nonce = body?.nonce;
    if (!nonce) {
      add('nonce', 'HARD_FAIL', 'empty nonce');
      return finish();
    }
    // A truthy-but-SIWE-invalid nonce passes the !nonce check, then buildSiweMessage throws
    // and the SIWE catch would mislabel it SOFT_SKIP (green). The real client builds the same
    // message (createSiweMessage) and would break every login, so a malformed server nonce is
    // an auth-pipeline HARD_FAIL. (Healthy nonce = hmac hex, ~222 chars → always passes.)
    if (!SIWE_NONCE_RE.test(nonce)) {
      add(
        'nonce',
        'HARD_FAIL',
        'server nonce violates SIWE grammar (8*ALPHA/DIGIT) — login pipeline broken',
      );
      return finish();
    }
    add('nonce', 'PASS');
  } catch {
    add('nonce', 'SOFT_SKIP', 'network/timeout');
    return finish();
  }

  // 2-3. build + sign SIWE (address must be checksummed). A throw here is a
  // client-side problem (env misconfig / signer error), not a production failure, so
  // treat it as SOFT_SKIP (→ SKIP verdict) like the other transient paths — never let
  // an unguarded sign exception masquerade as a deploy-reddening FAIL. The fixed
  // message also ensures a non-URL token in the exception can't slip past redactUrls.
  let message, signature;
  try {
    message = buildSiweMessage({
      address: account.address,
      domain: env.SIWE_DOMAIN,
      uri: base,
      chainId: Number(env.CHAIN_ID),
      nonce,
      now: now(),
    });
    signature = await signMessage({ message });
  } catch {
    add('siwe', 'SOFT_SKIP', 'SIWE build/sign failed (client-side)');
    return finish();
  }

  // 4. verify → JWT cookie
  let cookie;
  try {
    const res = await post('/api/auth/verify', { address: account.address, signature, message });
    if (res.status === 200) {
      // The mint path needs BOTH the httpOnly norosi_auth cookie (from headers) AND a
      // well-formed JSON body: the real client (useSiweAuth) does `await verifyResponse.json()`
      // UNCONDITIONALLY on the 200 path, and a SyntaxError there makes authenticate() return
      // false → the mint modal aborts. So a malformed/empty 200 body is unmintable → HARD_FAIL
      // (like the signature step), a transient abort/timeout → SOFT_SKIP, and a missing cookie
      // → HARD_FAIL.
      try {
        await res.json();
      } catch (e) {
        if (e instanceof SyntaxError) {
          add(
            'verify',
            'HARD_FAIL',
            'verify 200 returned non-JSON body — authenticate() would throw, unmintable',
          );
        } else {
          add('verify', 'SOFT_SKIP', 'body read timeout/network');
        }
        return finish();
      }
      cookie = parseAuthCookie(getSetCookieList(res.headers));
      if (!cookie) {
        add('verify', 'HARD_FAIL', 'VERIFY_COOKIE_MISSING');
        return finish();
      }
      add('verify', 'PASS', 'cookiePresent');
    } else if (res.status === 429 || res.status === 503) {
      // Transient status: SOFT_SKIP without reading the body (a gateway 503/429 HTML page
      // would otherwise throw SyntaxError and be misclassified).
      add('verify', 'SOFT_SKIP', `HTTP ${res.status}`);
      return finish();
    } else {
      // Hard non-200 (400/401/500/...): the body carries the error code we classify on. A
      // SyntaxError (empty/non-JSON body) means the verify response itself is broken → login
      // unusable → HARD_FAIL; an abort/timeout → SOFT_SKIP.
      let body;
      try {
        body = await res.json();
      } catch (e) {
        if (e instanceof SyntaxError) {
          add(
            'verify',
            'HARD_FAIL',
            `HTTP ${res.status} non-JSON/empty verify body — login pipeline broken`,
          );
        } else {
          add('verify', 'SOFT_SKIP', 'body read timeout/network');
        }
        return finish();
      }
      const v = classifyVerify(res.status, body);
      if (v === 'nonce-store' || v === 'transient') {
        add('verify', 'SOFT_SKIP', `HTTP ${res.status} ${body?.error ?? ''}`.trim());
      } else {
        add(
          'verify',
          'HARD_FAIL',
          `HTTP ${res.status} ${body?.error ?? ''} ${redactUrls(body?.message ?? '')}`.trim(),
        );
      }
      return finish();
    }
  } catch {
    add('verify', 'SOFT_SKIP', 'network/timeout');
    return finish();
  }

  // 5. signature (1 retry on transient, capped Retry-After). A 403 is the warm-key signal.
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await post(
        '/api/signature',
        { address: account.address, ...SAMPLE },
        { cookie: `norosi_auth=${cookie}` },
      );
    } catch {
      add('signature', 'SOFT_SKIP', 'network/timeout');
      break;
    }
    const s = classifySignature(res.status);
    if (s === 'transient' && attempt === 0) {
      await sleep(retryAfterMs(res.headers.get('retry-after')));
      continue;
    }
    if (s === 'pass') {
      // A 200 only PASSes if the response carries every field the mint needs — a
      // well-formed `signature` alone isn't enough (a dropped/malformed deadline / h3Values
      // / scaled coord / colorIndex would leave prod green but unmintable). A body-read
      // throw here is a timeout/abort (the deadline now spans body reads) → SOFT_SKIP, not
      // a false HARD_FAIL. See isCompleteSignatureResponse.
      let body;
      try {
        body = await res.json();
      } catch (e) {
        if (e instanceof SyntaxError) {
          // Malformed/empty JSON on a 200 = API contract regression: the real client
          // (useMintingLogic res.json() + parseSignatureResponse) would also throw here →
          // users cannot mint. HARD_FAIL. (AbortError/TypeError = timeout/network → below.)
          add(
            'signature',
            'HARD_FAIL',
            'signature 200 returned non-JSON body (parse failed) — unmintable',
          );
        } else {
          add('signature', 'SOFT_SKIP', 'body read timeout/network');
        }
        break;
      }
      const complete = isCompleteSignatureResponse(body, Math.floor(now() / 1000));
      add(
        'signature',
        complete ? 'PASS' : 'HARD_FAIL',
        complete ? undefined : 'incomplete or expired signature response (fails mint validation)',
      );
    } else if (s === 'transient') {
      add('signature', 'SOFT_SKIP', `HTTP ${res.status}`);
    } else if (s === 'warmkey-fail') {
      add(
        'signature',
        'HARD_FAIL',
        'WARM-KEY MISMATCH: SIGNER_PRIVATE_KEY != on-chain authorizedSigner (#153 #1 failure mode)',
      );
    } else if (s === 'auth-fail') {
      add('signature', 'HARD_FAIL', 'JWT rejected by /api/signature');
    } else {
      const body = await res.json().catch(() => ({}));
      add(
        'signature',
        'HARD_FAIL',
        `HTTP ${res.status} ${body?.error ?? ''} ${redactUrls(body?.message ?? '')}`.trim(),
      );
    }
    break;
  }

  // 6. OG (auxiliary) runs ONLY when the core (signature) PASSED. OG may red an
  // otherwise-good deploy on a genuine bug (500/400/bad-PNG), but it must NEVER
  // escalate a transient/unprovable core (signature SOFT_SKIP) — or an already-failed
  // core (403) — into a misleading verdict. If the core didn't PASS, the verdict is
  // already decided (SKIP or FAIL), so skip OG entirely (avoids the transient-503 +
  // OG-bug → false FAIL that would contradict the "transient never reds" guarantee).
  if (!results.some((r) => r.step === 'signature' && r.result === 'PASS')) {
    return finish();
  }
  let tokenId = env.TOKEN_ID;
  if (!tokenId && env.SUBGRAPH_URL) {
    try {
      const res = await fetchWithTimeout(fetchImpl, env.SUBGRAPH_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({ query: DISCOVERY_QUERY }),
      });
      if (res.status !== 200) {
        add('og', 'SOFT_SKIP', `discovery HTTP ${res.status}`);
        return finish();
      }
      // No .catch: a discovery body throw (timeout/parse) → this catch → SOFT_SKIP, like
      // every other body read. A valid empty result still resolves → no token → SKIP.
      tokenId = (await res.json())?.data?.tokens?.[0]?.tokenId ?? null;
    } catch {
      add('og', 'SOFT_SKIP', 'discovery network/timeout');
      return finish();
    }
  }
  if (!tokenId) {
    add('og', 'SKIP', 'no token');
    return finish();
  }
  try {
    const res = await get(`/api/og/${tokenId}`);
    let pngOk = false;
    if (res.status === 200) {
      const buf = Buffer.from(await res.arrayBuffer());
      const dims = parsePngDimensions(buf);
      // Require a complete PNG (valid IHDR header dims AND the IEND trailer): a truncated body
      // that keeps the header but drops the trailer won't render in social clients.
      pngOk = !!dims && dims.width === 1200 && dims.height === 630 && hasPngIendTrailer(buf);
    }
    const o = classifyOg(res.status, res.headers.get('content-type'), pngOk);
    add(
      'og',
      o === 'pass' ? 'PASS' : o === 'transient' ? 'SOFT_SKIP' : 'HARD_FAIL',
      `HTTP ${res.status}`,
    );
  } catch {
    add('og', 'SOFT_SKIP', 'network/timeout');
  }
  return finish();
}

// ─── Thin entry (runs only when executed directly) ───────────────────────────
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  } catch {
    return false;
  }
})();

if (isMain) {
  const raw = (process.env.SMOKE_WALLET_KEY ?? '').trim();
  if (raw === '') {
    // SKIP, but surface it: an unset key means this deploy was NOT smoke-validated.
    console.log(
      '::warning::smoke:production SKIPPED — SMOKE_WALLET_KEY unset; set it to validate the mint-signing path',
    );
    process.exit(0);
  }
  if (!PRIVATE_KEY_RE.test(raw)) {
    console.error('::error::SMOKE_WALLET_KEY malformed — expected 0x + 64 hex characters');
    process.exit(1);
  }
  let account;
  try {
    account = privateKeyToAccount(raw);
  } catch {
    // never surface the viem exception — its message embeds the key's decimal value
    console.error('::error::SMOKE_WALLET_KEY is not a valid secp256k1 private key');
    process.exit(1);
  }
  const baseOrigin = (() => {
    try {
      return new URL(process.env.BASE_URL || 'https://norosi.xyz').origin;
    } catch {
      return 'https://norosi.xyz';
    }
  })();
  const env = {
    BASE_URL: baseOrigin,
    CHAIN_ID: process.env.CHAIN_ID || '137',
    SIWE_DOMAIN: process.env.SIWE_DOMAIN || 'norosi.xyz',
    SUBGRAPH_URL: process.env.SUBGRAPH_URL,
    TOKEN_ID: process.env.TOKEN_ID,
    BASIC_AUTH: process.env.BASIC_AUTH, // optional "user:pass" for a basic-auth'd staging dry-run
  };
  console.log(
    `smoke:production → ${env.BASE_URL} (chain ${env.CHAIN_ID}, wallet ${maskAddr(account.address)})`,
  );
  runSmoke({ account, signMessage: (a) => account.signMessage(a), env })
    .then(({ verdict, results }) => {
      // Annotate the Actions run: FAIL → ::error:: (job also exits 1); SKIP → ::warning::
      // (exit 0, but visible so "green" isn't misread as "production verified").
      const { level, message } = summarize(verdict, results);
      if (level === 'error') console.error(`::error::${message}`);
      else if (level === 'warning') console.log(`::warning::${message}`);
      process.exit(verdict === 'FAIL' ? 1 : 0);
    })
    .catch((e) => {
      console.error(`::error::smoke crashed: ${redactUrls(e?.message ?? String(e))}`);
      process.exit(1);
    });
}
