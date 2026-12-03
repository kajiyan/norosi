import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseError, ContractFunctionZeroDataError, createPublicClient, http } from 'viem';
import { polygonChain } from '../../src/lib/chain/chainUtils';
import type { SignerResolution } from '../../src/lib/config/envFieldSchemas';

/**
 * Resolve the EXPECTED production signer address for the deploy preflight (Issue #177).
 *
 * Two sources, in order of authority:
 *   1. on-chain `authorizedSigner()` (mirrors the runtime /api/signature warm-key check;
 *      the pre-#151 `owner()` fallback was removed in #155 alongside the route shim).
 *      This is the authoritative value.
 *   2. the committed `deployment-polygon-latest.json` `authorizedSigner` — a best-effort
 *      reference used only when the on-chain read is unavailable.
 *
 * IO (fs + viem RPC) is isolated here so the verdict logic (`evaluateSigner` in
 * envFieldSchemas.ts) stays a pure, network-free, unit-testable function.
 */

// scripts/lib/ is one level deeper than scripts/check-contract-address.js, and this is
// an ESM module (no __dirname) — so resolve repo root with fileURLToPath + 4 levels up,
// NOT the 3-up that check-contract-address.js uses (that would stop at packages/).
const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, '../../../..');
export const POLYGON_MANIFEST_PATH = resolve(
  REPO_ROOT,
  'packages/contracts/deployments/deployment-polygon-latest.json',
);

const AUTHORIZED_SIGNER_ABI = [
  {
    type: 'function',
    name: 'authorizedSigner',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
] as const;

function readManifestSigner(): string | null {
  if (!existsSync(POLYGON_MANIFEST_PATH)) return null;
  try {
    const json = JSON.parse(readFileSync(POLYGON_MANIFEST_PATH, 'utf8')) as {
      authorizedSigner?: unknown;
    };
    return typeof json.authorizedSigner === 'string' && json.authorizedSigner.length > 0
      ? json.authorizedSigner
      : null;
  } catch {
    return null;
  }
}

async function readOnChainSigner(contract: `0x${string}`, rpcUrl: string): Promise<string> {
  // Parity with route.ts post-#155: authorizedSigner() is read directly with
  // no owner() fallback. Failures propagate to the caller, which classifies a
  // ZeroDataError as functionMissing (hard preflight failure) and degrades
  // only TRANSIENT errors to { onChain: null, rpcError } → manifest reference.
  const client = createPublicClient({ chain: polygonChain, transport: http(rpcUrl) });
  return (await client.readContract({
    address: contract,
    abi: AUTHORIZED_SIGNER_ABI,
    functionName: 'authorizedSigner',
  })) as string;
}

export async function resolveExpectedSigner(
  env: Record<string, string | undefined> = process.env,
): Promise<SignerResolution> {
  const manifest = readManifestSigner();

  const key = (env.PROD_ALCHEMY_SERVER_KEY ?? '').trim();
  const contract = (env.POLYGON_CONTRACT_ADDRESS ?? '').trim();
  if (!key || !contract) {
    return {
      onChain: null,
      manifest,
      rpcError: 'PROD_ALCHEMY_SERVER_KEY or POLYGON_CONTRACT_ADDRESS not set',
    };
  }

  const rpcUrl = `https://polygon-mainnet.g.alchemy.com/v2/${key}`;
  try {
    const onChain = await readOnChainSigner(contract as `0x${string}`, rpcUrl);
    return { onChain, manifest };
  } catch (e) {
    // #155 review finding: a ZeroDataError is NOT a transient RPC failure — the
    // contract categorically lacks authorizedSigner() (pre-#151 deployment or a
    // wrong POLYGON_CONTRACT_ADDRESS). Post-#155 the runtime fail-closes every
    // /api/signature request with a 503 for such a contract, and the deploy
    // smoke treats 503s as transient — so this preflight is the only gate that
    // can block the deploy. Classify it (walk() — readContract wraps the cause
    // in ContractFunctionExecutionError) so evaluateSigner hard-fails instead
    // of degrading to the manifest-fallback warning path.
    const functionMissing =
      e instanceof BaseError &&
      e.walk((err) => err instanceof ContractFunctionZeroDataError) !== null;
    if (functionMissing) {
      return {
        onChain: null,
        manifest,
        rpcError: 'authorizedSigner() missing on contract (ContractFunctionZeroDataError)',
        functionMissing: true,
      };
    }
    // Do NOT surface the raw error message — viem transport errors embed the request URL
    // (which contains PROD_ALCHEMY_SERVER_KEY). Return only the safe error class name.
    return { onChain: null, manifest, rpcError: `RPC read failed (${(e as Error).name})` };
  }
}
