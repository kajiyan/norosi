#!/usr/bin/env node
/**
 * Hard-fails dev / build startup if NEXT_PUBLIC_CONTRACT_ADDRESS drifts from
 * the latest contract deployment recorded in
 * packages/contracts/deployments/deployment-<network>-latest.json.
 *
 * Wired into predev / predev:ssl / prebuild via package.json so a developer
 * who forgot to update .env.local after a fresh contract deploy hits a clear
 * actionable message before they ever click "Mint" and see a generic failure.
 *
 * Resolution order for the "effective" frontend address (matches Next.js):
 *   1. process.env.NEXT_PUBLIC_CONTRACT_ADDRESS  (injected by SST / CI)
 *   2. NEXT_PUBLIC_CONTRACT_ADDRESS line in .env.local
 *
 * Network selection:
 *   process.env.NEXT_PUBLIC_NETWORK → .env.local NEXT_PUBLIC_NETWORK → 'amoy'.
 *   The selected network determines which deployment-<network>-latest.json
 *   we load — supporting amoy, sepolia, polygon, or any future network whose
 *   manifest is tracked in packages/contracts/deployments/.
 *
 * Behavior:
 *   - Mismatch (effective address ≠ deployment JSON) → exit 1 with diff.
 *   - Effective address is the zero address (0x0000…0000) → INFO + skip.
 *     ci.yml's build-frontend job intentionally injects this placeholder for
 *     bundle verification when no live contract address is available.
 *   - Effective address absent → INFO, exit 0 (first-time setup, .env.local
 *     missing, or unset env — nothing to validate against).
 *   - Deployment manifest missing while an effective address IS set → exit 1.
 *     A network has been selected and an address was provided, but the
 *     source-of-truth manifest isn't in the repo. This is the case the
 *     review surfaced: prior behavior of "WARN+continue" silently let stale
 *     secrets through CI when the manifest was gitignored. The canonical
 *     manifests are now tracked (see root .gitignore overrides), so a
 *     missing manifest is a real misconfiguration that should block.
 *   - .env.example drift → WARN only (not blocking).
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FRONTEND_DIR = path.resolve(__dirname, '..');
const DEPLOYMENTS_DIR = path.join(REPO_ROOT, 'packages', 'contracts', 'deployments');

const CONTRACT_NAME = 'GeoRelationalNFT';
const ADDRESS_KEY = 'NEXT_PUBLIC_CONTRACT_ADDRESS';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const cyan = (s) => `\x1b[36m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;

function readDotenv(filepath) {
  if (!fs.existsSync(filepath)) return null;
  const text = fs.readFileSync(filepath, 'utf8');
  const lines = text.split(/\r?\n/);
  const out = {};
  for (const line of lines) {
    if (!line || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

function normalizeAddress(addr) {
  return (addr || '').trim().toLowerCase();
}

function resolveNetwork(processEnv, localEnv) {
  return (
    processEnv.NEXT_PUBLIC_NETWORK ||
    (localEnv && localEnv.NEXT_PUBLIC_NETWORK) ||
    'amoy'
  ).trim();
}

function loadDeploymentAddress(network) {
  const filepath = path.join(DEPLOYMENTS_DIR, `deployment-${network}-latest.json`);
  if (!fs.existsSync(filepath)) {
    return { ok: false, reason: `deployment file missing: ${filepath}` };
  }
  let json;
  try {
    json = JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch (err) {
    return { ok: false, reason: `failed to parse ${filepath}: ${err.message}` };
  }
  const addr = json && json.contracts && json.contracts[CONTRACT_NAME];
  if (!addr) {
    return { ok: false, reason: `${CONTRACT_NAME} address missing in ${filepath}` };
  }
  return { ok: true, address: addr, filepath };
}

function main() {
  const localEnvPath = path.join(FRONTEND_DIR, '.env.local');
  const exampleEnvPath = path.join(FRONTEND_DIR, '.env.example');
  const localEnv = readDotenv(localEnvPath);
  const exampleEnv = readDotenv(exampleEnvPath);

  const network = resolveNetwork(process.env, localEnv);

  const effective = process.env[ADDRESS_KEY] ?? (localEnv && localEnv[ADDRESS_KEY]) ?? null;
  const effectiveSource = process.env[ADDRESS_KEY]
    ? 'process.env'
    : localEnv && localEnv[ADDRESS_KEY]
      ? localEnvPath
      : null;

  const deployment = loadDeploymentAddress(network);

  // .env.example drift — warn only, regardless of effective state.
  if (deployment.ok && exampleEnv && exampleEnv[ADDRESS_KEY]) {
    if (normalizeAddress(exampleEnv[ADDRESS_KEY]) !== normalizeAddress(deployment.address)) {
      console.warn(
        yellow(
          `[check-contract-address] WARN: .env.example ${ADDRESS_KEY} (${exampleEnv[ADDRESS_KEY]}) does not match latest deployment (${deployment.address}). Update .env.example to avoid misleading new contributors.`,
        ),
      );
    }
  }

  // No effective address → nothing to validate against (fresh setup / .env.local missing).
  if (!effective) {
    if (!localEnv) {
      console.log(
        cyan(
          `[check-contract-address] .env.local not found — assuming fresh setup or CI. Effective ${ADDRESS_KEY} will need to be injected by SST / CI.`,
        ),
      );
    } else {
      console.log(
        cyan(
          `[check-contract-address] ${ADDRESS_KEY} not set (neither process.env nor .env.local). Skipping comparison.`,
        ),
      );
    }
    return 0;
  }

  // Zero address is a sentinel for "intentionally not configured" — used by
  // ci.yml's build-frontend bundle-verification job. Treat as skip, not mismatch.
  if (normalizeAddress(effective) === normalizeAddress(ZERO_ADDRESS)) {
    console.log(
      cyan(
        `[check-contract-address] ${ADDRESS_KEY} is the zero address — treating as a CI/bundle-verification placeholder, skipping comparison.`,
      ),
    );
    return 0;
  }

  // Effective address IS set but no manifest to compare against → hard fail.
  // (Previously this was a soft warn that silently let stale secrets through
  // CI deploys because the manifests were gitignored. The root .gitignore now
  // tracks deployment-<network>-latest.json for canonical networks — a missing
  // manifest at this point means the network was selected but its manifest is
  // not in the repo yet, which is a real misconfiguration.)
  if (!deployment.ok) {
    console.error('');
    console.error(red(bold(`[check-contract-address] DEPLOYMENT MANIFEST UNAVAILABLE`)));
    console.error('');
    console.error(`  Reason: ${deployment.reason}`);
    console.error('');
    console.error(`  Selected network: ${network}`);
    console.error(`  Effective ${ADDRESS_KEY} (${effectiveSource}):`);
    console.error(`    ${effective}`);
    console.error('');
    console.error(bold('  Why this fails:'));
    console.error('    An address was provided but there is no manifest to compare it against,');
    console.error('    so we cannot tell whether the deploy targets the right contract.');
    console.error('');
    console.error(bold('  Fix:'));
    console.error(
      `    Commit packages/contracts/deployments/deployment-${network}-latest.json to the repo`,
    );
    console.error(
      '    (the root .gitignore has carve-outs for amoy/sepolia/polygon manifests). For new',
    );
    console.error(
      '    networks, deploy via `pnpm deploy:<network>` to generate the manifest, then add it.',
    );
    console.error('');
    return 1;
  }

  if (normalizeAddress(effective) === normalizeAddress(deployment.address)) {
    console.log(
      green(
        `[check-contract-address] OK — ${ADDRESS_KEY} matches ${path.relative(REPO_ROOT, deployment.filepath)} (${deployment.address}).`,
      ),
    );
    return 0;
  }

  // Mismatch — hard fail with actionable instructions.
  console.error('');
  console.error(red(bold('[check-contract-address] CONTRACT ADDRESS MISMATCH')));
  console.error('');
  console.error(`  Selected network: ${network}`);
  console.error(`  Expected (from ${path.relative(REPO_ROOT, deployment.filepath)}):`);
  console.error(`    ${green(deployment.address)}`);
  console.error('');
  console.error(`  Actual (${effectiveSource}):`);
  console.error(`    ${red(effective)}`);
  console.error('');
  console.error(bold('  Why this matters:'));
  console.error('    Frontend ABI / EIP-712 signature server expect the latest deployment.');
  console.error('    Calling an older deployed contract with the new ABI selector reverts at');
  console.error('    simulation time and surfaces as a confusing "Mint Failed".');
  console.error('');
  console.error(bold('  Fix:'));
  if (effectiveSource === localEnvPath) {
    console.error(`    Update ${path.relative(REPO_ROOT, localEnvPath)} so that`);
    console.error(`      ${ADDRESS_KEY}=${deployment.address}`);
    console.error('    Then restart your dev server (pnpm dev:ssl).');
  } else {
    console.error(`    Update the ${ADDRESS_KEY} env var so it equals ${deployment.address}.`);
  }
  console.error('');
  return 1;
}

process.exit(main());
