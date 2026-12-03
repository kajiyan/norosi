#!/usr/bin/env node
/**
 * Dev (Amoy) signer preflight — mirrors the production `check:prod-secrets`
 * signer check (Issue #177) for the dev stage.
 *
 * `deploy-dev.yml` already runs `check:contract-address` (NEXT_PUBLIC_CONTRACT_ADDRESS
 * vs the committed Amoy manifest), but it does NOT verify the warm key. So a deploy
 * that advances the `CONTRACT_ADDRESS` secret to a redeployed Amoy contract while
 * forgetting to rotate `SIGNER_PRIVATE_KEY` would deploy "successfully" — and then
 * `/api/signature` returns 403 for EVERY mint, because route.ts checks the new
 * contract's `authorizedSigner()` against the configured (stale) key.
 *
 * This guard hard-fails the dev deploy when the address derived from
 * `SIGNER_PRIVATE_KEY` does not match the committed `deployment-amoy-latest.json`
 * `authorizedSigner` — turning the "rotate the warm key" runbook step into an
 * enforced gate (see PR #194, key-compromise V4.1 redeploy).
 *
 * Manifest-based (offline, deterministic): the committed Amoy manifest is the
 * source of truth for the dev deploy and is verified to match on-chain at deploy time.
 *
 * Safety: the private key value is NEVER logged. viem's invalid-key exception can
 * embed the key's decimal value, so we emit a fixed message instead of the raw error.
 * Addresses are masked.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { signerPrivateKeySchema } from '../src/lib/config/envFieldSchemas';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const MANIFEST_PATH = resolve(
  REPO_ROOT,
  'packages/contracts/deployments/deployment-amoy-latest.json',
);

const mask = (a?: string | null): string =>
  a && a.length >= 10 ? `${a.slice(0, 6)}…${a.slice(-4)}` : '(none)';

function main(): number {
  // Validate against the SAME rule the runtime enforces (signerPrivateKeySchema:
  // `0x` + 64 hex). Any failure — missing / empty, an unprefixed bare-hex key, or any
  // other malformed value — is a hard error here, so a secret that would break the
  // deployed app's EnvironmentValidator (and `/api/signature`) at runtime is caught in
  // this gate instead of shipping a broken staging. No normalization and no skip-on-empty:
  // GitHub passes an absent secret as "", and a bare key the runtime rejects must fail here too.
  const rawKey = process.env.SIGNER_PRIVATE_KEY ?? '';
  if (!signerPrivateKeySchema.safeParse(rawKey).success) {
    // Never echo the value.
    console.error(
      '::error::SIGNER_PRIVATE_KEY is missing or malformed — it must be `0x` followed by 64 hex ' +
        'characters (the rule the runtime signerPrivateKeySchema enforces). Set/rotate the dev secret before deploying.',
    );
    return 1;
  }

  let derived: string;
  try {
    derived = privateKeyToAccount(rawKey as `0x${string}`).address;
  } catch {
    // Never surface viem's message — it can include the key's decimal value.
    console.error('::error::SIGNER_PRIVATE_KEY is not a valid secp256k1 private key.');
    return 1;
  }

  if (!existsSync(MANIFEST_PATH)) {
    console.warn(
      '::warning::deployment-amoy-latest.json not found — skipping Amoy signer preflight.',
    );
    return 0;
  }

  let expected: unknown;
  try {
    expected = (JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as { authorizedSigner?: unknown })
      .authorizedSigner;
  } catch {
    console.error('::error::deployment-amoy-latest.json is not valid JSON.');
    return 1;
  }
  if (typeof expected !== 'string' || expected.length === 0) {
    console.warn(
      '::warning::Amoy manifest has no authorizedSigner — skipping Amoy signer preflight.',
    );
    return 0;
  }

  if (derived.toLowerCase() !== expected.toLowerCase()) {
    console.error(
      `::error::SIGNER_PRIVATE_KEY derives ${mask(derived)} but the committed Amoy manifest's ` +
        `authorizedSigner is ${mask(expected)}. Rotate the dev SIGNER_PRIVATE_KEY to the deployed ` +
        `Amoy warm signer before deploying, or /api/signature returns 403 for every mint.`,
    );
    return 1;
  }

  console.log(
    `Amoy signer preflight OK: SIGNER_PRIVATE_KEY matches the manifest authorizedSigner (${mask(expected)}).`,
  );
  return 0;
}

process.exit(main());
