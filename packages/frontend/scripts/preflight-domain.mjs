#!/usr/bin/env node
// Domain pre-flight (Issue #227): fast-fail BEFORE a production `sst deploy` so ACM never
// hangs 15-25 min in PENDING_VALIDATION on a silent mis-config. Three checks:
//   1. DNS CAA (DoH)           — norosi.xyz's CAA must authorize an Amazon CA (or be absent).
//   2. Cloudflare token + zone — the deploy's token must be active + see the norosi.xyz zone
//                                in the right account, else SST never writes the ACM
//                                validation CNAME (sst.cloudflare.dns needs Zone:Read+DNS:Edit).
//   3. Reown projectId         — NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID must be a real 32-hex id
//                                (wagmi.ts:81 falls back to dummy-project-id → dead
//                                WalletConnect), plus advisory liveness + a domain-verification
//                                reminder.
//
//   node scripts/preflight-domain.mjs
//
// Verdict: any HARD_FAIL → FAIL (exit 1); else PASS (exit 0, warnings allowed). Transient
// network (DoH / Cloudflare / Reown 5xx / timeout) is SOFT_SKIP — never reds the deploy.
// Cloudflare is a HARD gate ONLY when DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE is set (production);
// locally (no token / flag unset) it SOFT_SKIPs.
//
// SECURITY: the Cloudflare API token is never logged; errors run through redactUrls(); the
// projectId is masked. No AWS calls — this runs in the pre-OIDC validation cluster.

import { pathToFileURL } from 'node:url';
import {
  parentDomains,
  parseCaaRecord,
  evaluateCaa,
  validateProjectId,
  aggregateVerdict,
  summarize,
  redactUrls,
  maskProjectId,
  firstPresent,
  DEFAULT_REGISTRABLE_DOMAIN,
} from './preflightDomainLib.mjs';

const FETCH_TIMEOUT_MS = 10_000;
const CF_API = 'https://api.cloudflare.com/client/v4';
const REOWN_RPC = 'https://rpc.walletconnect.org/v1';
// DoH JSON resolvers (RFC 8484 / Google JSON). dns.google primary, cloudflare-dns fallback —
// the two-provider fallback is the resilience against a single-resolver blip (no same-provider
// retry needed). Both return { Status, Answer: [{ name, type, TTL, data }] }; CAA type = 257.
const DOH_PROVIDERS = [
  {
    name: 'dns.google',
    url: (n) => `https://dns.google/resolve?name=${encodeURIComponent(n)}&type=CAA`,
  },
  {
    name: 'cloudflare-dns.com',
    url: (n) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(n)}&type=CAA`,
  },
];
const TRUTHY = new Set(['1', 'true', 'yes']);
const isTruthy = (v) =>
  TRUTHY.has(
    String(v ?? '')
      .trim()
      .toLowerCase(),
  );

/** fetch with a 10s deadline that stays armed through body consumption; the timer is
 *  `.unref()`'d so it never keeps the process — or `node --test` — alive after the request settles. */
async function fetchWithTimeout(fetchImpl, url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs).unref();
  return fetchImpl(url, { ...opts, signal: controller.signal });
}

/** One CAA DoH query for one name via one provider. Returns { rawCount, records }: rawCount =
 *  number of CAA Answer entries the resolver returned (so "absent" ≠ "unreadable"), records =
 *  those that parsed to presentation form. Throws on network / non-200 / bad-envelope. */
async function dohCaaQuery(fetchImpl, provider, name) {
  const res = await fetchWithTimeout(fetchImpl, provider.url(name), {
    headers: { accept: 'application/dns-json' },
  });
  if (res.status !== 200) throw new Error(`${provider.name} HTTP ${res.status}`);
  const json = await res.json();
  // DNS RCODE in the DoH envelope: 0 = NOERROR (empty Answer ⇒ genuinely no CAA), 3 = NXDOMAIN
  // (name doesn't exist ⇒ climb to the parent). Anything else (2=SERVFAIL, 5=REFUSED, …) —
  // OR a missing / non-numeric Status (a malformed/proxied envelope) — means the resolver could
  // not authoritatively answer. Throw so the caller falls back / SOFT_SKIPs instead of mistaking
  // a resolver failure for "no CAA restriction" (a false PASS). Only 0/3 are trusted as authoritative.
  const status = json?.Status;
  if (typeof status !== 'number' || (status !== 0 && status !== 3)) {
    throw new Error(`${provider.name} DNS Status ${status}`);
  }
  const answers = Array.isArray(json?.Answer) ? json.Answer : [];
  const caa = answers.filter((a) => a && a.type === 257 && typeof a.data === 'string');
  const records = caa.map((a) => parseCaaRecord(a.data)).filter((r) => r !== null);
  return { rawCount: caa.length, records };
}

/** 1. CAA — climb fqdn → TLD; the FIRST name with a CAA RRset is the CA's target. Only a fully
 *  readable RRset at a name with NO unreachable descendant yields a definitive PASS/HARD_FAIL;
 *  anything we can't fully see (a dropped record, an unreachable more-specific name, all-
 *  unparseable, total unreachability) is SOFT_SKIP — never a PASS from an incomplete view. */
async function checkCaa(fetchImpl, env, log, add) {
  const domain = (env.PREFLIGHT_DOMAIN || DEFAULT_REGISTRABLE_DOMAIN).trim().toLowerCase();
  // RFC 8659 climb to the TLD (independent of PREFLIGHT_REGISTRABLE_DOMAIN, which only names the
  // Cloudflare zone) so an ancestor CAA above the registrable domain can't slip through.
  const names = parentDomains(domain); // [most-specific, …, TLD]
  let anyResponded = false;
  let unresolvedBelow = false; // a MORE-SPECIFIC name in the climb was unreachable

  for (const name of names) {
    let q = null;
    for (const provider of DOH_PROVIDERS) {
      try {
        q = await dohCaaQuery(fetchImpl, provider, name);
        break;
      } catch (e) {
        log.log(`  [..] CAA ${name} via ${provider.name}: ${redactUrls(e?.message ?? 'error')}`);
      }
    }
    if (!q) {
      unresolvedBelow = true; // can't tell if this (more-specific) name carries a blocking CAA
      continue;
    }
    anyResponded = true;
    if (q.rawCount === 0) continue; // no CAA at this level → climb to the parent

    // Found a CAA RRset at `name`. Reasons it may still be untrustworthy:
    //  (a) a more-specific name below was unreachable — CAA climbing stops at the FIRST RRset, so
    //      that unknown descendant could carry a different (blocking) policy that takes precedence;
    //  (b) part of THIS RRset didn't parse — we can't see the whole set, and a dropped critical
    //      record can block issuance. Either way → unverifiable (SOFT_SKIP), never a subset PASS.
    if (unresolvedBelow) {
      add(
        'caa',
        'SOFT_SKIP',
        `a more-specific name below ${name} was unreachable — its CAA can't be ruled out, could not verify`,
      );
      return;
    }
    if (q.records.length < q.rawCount) {
      add(
        'caa',
        'SOFT_SKIP',
        `${name} returned ${q.rawCount} CAA record(s) but ${q.rawCount - q.records.length} could not be parsed — could not verify the full RRset`,
      );
      return;
    }
    const { ok, reason } = evaluateCaa(q.records);
    add('caa', ok ? 'PASS' : 'HARD_FAIL', `${name}: ${reason}`);
    return;
  }

  // No climbed name returned a CAA RRset.
  if (unresolvedBelow) {
    add(
      'caa',
      'SOFT_SKIP',
      `CAA lookup unreachable for one or more names under ${domain} — could not verify`,
    );
  } else if (anyResponded) {
    add('caa', 'PASS', `no CAA restriction on ${domain} (Amazon CA may issue)`);
  } else {
    add('caa', 'SOFT_SKIP', `CAA lookup produced no usable result for ${domain}`);
  }
}

/** 2. Cloudflare token + zone. HARD when DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE is set (prod),
 *  else WARN. Token absent: HARD if required, SOFT_SKIP locally. Transient → SOFT_SKIP. */
async function checkCloudflare(fetchImpl, env, log, add) {
  // The deploy forwards these secrets to SST UNTRIMMED, so keep the RAW value (to detect a
  // paste-with-newline/space) next to the trimmed value used for the API calls.
  const rawToken = env.CLOUDFLARE_API_TOKEN ?? '';
  const token = rawToken.trim();
  // Read the account id, PREFERRING CLOUDFLARE_DEFAULT_ACCOUNT_ID — that is the var SST /
  // sst.cloudflare.dns() actually consumes (the deploy maps secrets.CLOUDFLARE_ACCOUNT_ID to it).
  // The plain CLOUDFLARE_ACCOUNT_ID is only a fallback alias; if both are set, verify the value
  // the deploy will use, not a possibly-stale alias.
  const rawAccountId = firstPresent(env.CLOUDFLARE_DEFAULT_ACCOUNT_ID, env.CLOUDFLARE_ACCOUNT_ID);
  const accountId = rawAccountId.trim();
  const registrable = (env.PREFLIGHT_REGISTRABLE_DOMAIN || DEFAULT_REGISTRABLE_DOMAIN)
    .trim()
    .toLowerCase();
  const required = isTruthy(env.DOMAIN_PREFLIGHT_REQUIRE_CLOUDFLARE);
  // Deterministic "this would break the deploy" → HARD in prod, advisory WARN otherwise.
  const fail = (detail) => add('cloudflare', required ? 'HARD_FAIL' : 'WARN', detail);
  const auth = { authorization: `Bearer ${token}`, accept: 'application/json' };

  if (!token) {
    if (required) {
      add(
        'cloudflare',
        'HARD_FAIL',
        'CLOUDFLARE_API_TOKEN is unset but required for production — SST cannot write the ACM validation record',
      );
    } else {
      add(
        'cloudflare',
        'SOFT_SKIP',
        'CLOUDFLARE_API_TOKEN unset (local run) — skipping Cloudflare check',
      );
    }
    return;
  }

  // Padded secrets: the deploy passes the RAW value to SST, so a trimmed-clean preflight would
  // mask a paste-with-newline/space that breaks token auth or account selection at deploy time.
  if (rawToken !== token) {
    fail(
      'CLOUDFLARE_API_TOKEN has leading/trailing whitespace — SST receives the raw padded value and may fail to authenticate',
    );
    if (required) return;
  }
  if (rawAccountId !== accountId) {
    fail(
      'CLOUDFLARE_ACCOUNT_ID has leading/trailing whitespace — SST receives the raw padded value and may select the wrong account',
    );
    if (required) return;
  }
  // In production the account id MUST be present: an unset value lets SST's default-account
  // fallback pick a different account than the one owning the zone (multi-account tokens). This
  // is DETERMINISTIC local config, so it runs BEFORE the network calls — a transient Cloudflare
  // 429/5xx must not SOFT_SKIP past a guaranteed-missing required account and report PASS.
  if (required && !accountId) {
    add(
      'cloudflare',
      'HARD_FAIL',
      `CLOUDFLARE_ACCOUNT_ID is unset in production — cannot prove the ${registrable} zone is in the deploy account (a multi-account token could select the wrong default)`,
    );
    return;
  }

  // (a) token active?  /user/tokens/verify proves active, NOT scope (Zone:Read+DNS:Edit) — the
  // zone-visibility check below covers the Zone:Read the deploy also needs; a DNS:Edit *write*
  // cannot be proven non-destructively (documented caveat in DEPLOYMENT.md).
  try {
    const res = await fetchWithTimeout(fetchImpl, `${CF_API}/user/tokens/verify`, {
      headers: auth,
    });
    if (res.status === 429 || res.status >= 500) {
      add('cloudflare', 'SOFT_SKIP', `token verify HTTP ${res.status} (transient)`);
      return;
    }
    const json = await res.json().catch(() => null);
    if (res.status !== 200 || !json?.success || json?.result?.status !== 'active') {
      fail(
        `Cloudflare API token is not active (verify HTTP ${res.status}, status "${json?.result?.status ?? 'unknown'}") — SST cannot manage DNS`,
      );
      return;
    }
  } catch (e) {
    add(
      'cloudflare',
      'SOFT_SKIP',
      `token verify network/timeout: ${redactUrls(e?.message ?? 'error')}`,
    );
    return;
  }

  // (b) zone visible + active + correct account?  GET /zones?name= needs Zone:Read — the same
  // permission sst.cloudflare.dns() needs to resolve the zone, so a 403 / 0-zones here reliably
  // predicts a deploy that hangs writing the validation CNAME.
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${CF_API}/zones?name=${encodeURIComponent(registrable)}`,
      { headers: auth },
    );
    if (res.status === 429 || res.status >= 500) {
      add('cloudflare', 'SOFT_SKIP', `zones HTTP ${res.status} (transient)`);
      return;
    }
    const json = await res.json().catch(() => null);
    if (res.status === 403 || json?.success === false) {
      fail(
        `Cloudflare token cannot list the ${registrable} zone (HTTP ${res.status}) — needs Zone:Read + DNS:Edit; SST will hang writing the ACM validation CNAME`,
      );
      return;
    }
    const zone = (Array.isArray(json?.result) ? json.result : []).find(
      (z) => String(z?.name).toLowerCase() === registrable,
    );
    if (!zone) {
      fail(
        `the ${registrable} zone is not visible to this Cloudflare token (wrong token/account) — SST cannot write the ACM validation record`,
      );
      return;
    }
    if (accountId && zone.account?.id && zone.account.id !== accountId) {
      fail(
        `${registrable} belongs to Cloudflare account ${zone.account.id}, not the configured ${accountId} — account mismatch`,
      );
      return;
    }
    // A non-active zone (e.g. "pending" — nameservers not yet switched to Cloudflare) is not the
    // authoritative DNS, so SST writes the ACM validation CNAME where it can't resolve publicly →
    // ACM still hangs. HARD in prod, advisory WARN otherwise.
    if (zone.status && zone.status !== 'active') {
      fail(
        `${registrable} zone status is "${zone.status}" (not active) — Cloudflare is not the authoritative DNS yet, so the ACM validation CNAME won't resolve publicly`,
      );
      if (required) return;
    }
    const acct = !accountId
      ? ' (account id not provided — not cross-checked)'
      : zone.account?.id === accountId
        ? ', account matches'
        : '';
    add('cloudflare', 'PASS', `token active + ${registrable} zone visible${acct}`);
  } catch (e) {
    add('cloudflare', 'SOFT_SKIP', `zones network/timeout: ${redactUrls(e?.message ?? 'error')}`);
  }
}

/** 3. Reown projectId — HARD format gate + advisory liveness + advisory domain verification. */
async function checkReown(fetchImpl, env, log, add) {
  const rawProjectId = firstPresent(
    env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
    env.WALLETCONNECT_PROJECT_ID,
  );
  const projectId = rawProjectId.trim();
  const skipFormat = isTruthy(env.DOMAIN_PREFLIGHT_SKIP_PROJECTID_FORMAT);
  const domain = (env.PREFLIGHT_DOMAIN || DEFAULT_REGISTRABLE_DOMAIN).trim().toLowerCase();

  // Padded secret: sst.config.ts injects NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID into the bundle
  // UNTRIMMED, so a paste-with-newline/space reaches the WalletConnect relay (which rejects it)
  // while a trimmed-clean preflight would report PASS. Always HARD (the projectId gate is
  // unconditional); skip liveness on a value we already know the deploy ships broken.
  if (projectId !== '' && rawProjectId !== projectId) {
    add(
      'reown-projectid',
      'HARD_FAIL',
      `WALLETCONNECT_PROJECT_ID has leading/trailing whitespace — the bundle receives the raw padded value (projectId ${maskProjectId(projectId)})`,
    );
    return;
  }

  // (a) format — HARD gate (escape hatch only downgrades a *format* miss, never empty/placeholder)
  const v = validateProjectId(projectId);
  if (!v.ok) {
    const placeholder = projectId === '' || projectId === 'dummy-project-id';
    if (skipFormat && !placeholder) {
      add(
        'reown-projectid',
        'WARN',
        `${v.reason} — allowed by DOMAIN_PREFLIGHT_SKIP_PROJECTID_FORMAT`,
      );
    } else {
      add('reown-projectid', 'HARD_FAIL', `${v.reason} (projectId ${maskProjectId(projectId)})`);
      return; // a malformed id makes liveness meaningless
    }
  } else {
    add('reown-projectid', 'PASS', `projectId ${maskProjectId(projectId)} is well-formed`);
  }

  // (b) liveness — advisory: a definitive reject hints the project doesn't exist / domain isn't
  // allowlisted, but a public RPC blip must never red a deploy.
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${REOWN_RPC}?chainId=eip155:137&projectId=${encodeURIComponent(projectId)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      },
    );
    if (res.status === 200) {
      add('reown-liveness', 'PASS', 'projectId accepted by the Reown RPC');
    } else if (res.status === 401 || res.status === 403) {
      add(
        'reown-liveness',
        'WARN',
        `Reown RPC rejected the projectId (HTTP ${res.status}) — confirm it exists and norosi.xyz is on the allowlist`,
      );
    } else {
      add('reown-liveness', 'SOFT_SKIP', `Reown RPC HTTP ${res.status} (transient)`);
    }
  } catch (e) {
    add(
      'reown-liveness',
      'SOFT_SKIP',
      `Reown RPC network/timeout: ${redactUrls(e?.message ?? 'error')}`,
    );
  }

  // (c) domain verification — advisory only: the well-known file can't be deterministically
  // asserted from CI (DNS-TXT verification is also valid, and pre-first-deploy it won't exist).
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `https://${domain}/.well-known/walletconnect.txt`,
      {
        headers: { accept: 'text/plain' },
      },
    );
    if (res.status === 200) {
      const txt = (await res.text().catch(() => '')).trim();
      add(
        'reown-domain',
        txt ? 'INFO' : 'WARN',
        txt
          ? `/.well-known/walletconnect.txt is served on ${domain}`
          : `/.well-known/walletconnect.txt on ${domain} is empty`,
      );
    } else {
      add(
        'reown-domain',
        'WARN',
        `${domain}/.well-known/walletconnect.txt → HTTP ${res.status} (may be DNS-TXT verified or pre-first-deploy)`,
      );
    }
  } catch (e) {
    add(
      'reown-domain',
      'SOFT_SKIP',
      `walletconnect.txt fetch failed: ${redactUrls(e?.message ?? 'error')}`,
    );
  }
  log.log(
    '  note: set the domain allowlist + Verify-API domain at dashboard.reown.com (project NOROSI) for the wallet "verified" badge.',
  );
}

/**
 * Injectable core. Tests pass fetchImpl / env / log. Runs the three checks, logs each result,
 * and returns { results, verdict } — never throws a secret-bearing error.
 */
export async function runDomainPreflight({
  fetchImpl = globalThis.fetch,
  env = process.env,
  log = console,
} = {}) {
  const results = [];
  const add = (check, result, detail) =>
    results.push({ check, result, ...(detail ? { detail } : {}) });

  await checkCaa(fetchImpl, env, log, add);
  await checkCloudflare(fetchImpl, env, log, add);
  await checkReown(fetchImpl, env, log, add);

  const verdict = aggregateVerdict(results);
  for (const r of results) log.log(`  [${r.result}] ${r.check}${r.detail ? `: ${r.detail}` : ''}`);
  log.log(`verdict: ${verdict}`);
  return { results, verdict };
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
  const domain = (process.env.PREFLIGHT_DOMAIN || DEFAULT_REGISTRABLE_DOMAIN).trim();
  console.log(`preflight:domain → ${domain} (CAA + Cloudflare token/zone + Reown projectId)`);
  runDomainPreflight({})
    .then(({ verdict, results }) => {
      const { level, message } = summarize(verdict, results);
      if (level === 'error') console.error(`::error::${message}`);
      else if (level === 'warning') console.log(`::warning::${message}`);
      process.exit(verdict === 'FAIL' ? 1 : 0);
    })
    .catch((e) => {
      console.error(`::error::preflight:domain crashed: ${redactUrls(e?.message ?? String(e))}`);
      process.exit(1);
    });
}
