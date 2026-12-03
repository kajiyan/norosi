/**
 * Issue #227 — single source of truth for the 6-contract deploy gas baseline
 * and the mainnet deploy-balance policy. Also holds the mainnet RPC rules (Issue #438,
 * at the bottom) — the other pure rule shared by the config, the preflight and the deploy.
 *
 * Side-effect-free (no `main()`, no I/O, no ethers/hardhat import) so it can be
 * imported by `scripts/gas-baseline.ts`, `scripts/deploy.ts`,
 * `scripts/check-deploy-ready.ts`, and `test/deploy-gas.test.ts` without any of
 * the module-scope deploy/guard side effects those scripts carry.
 *
 * V2 (Issue #426) changed the suite: NOROSIFont → NOROSIIcons (icon outlines, a
 * larger contract), GeoMetadata became the renderer (constructor arg + tokenURI
 * assembly), GeoRelationalNFT's bytecode shrank — but its constructor now dry-runs
 * the renderer (renders one blank token, ~2.76M gas; the same check setRenderer
 * runs), so its deploy gas is higher than V1's.
 *  - {@link DEPLOY_GAS_LOCAL} is what `pnpm gas:baseline` measures in the
 *    in-process hardhat EVM for the current source (solc 0.8.24 / optimizer runs
 *    75 / viaIR / cancun / bytecodeHash none). Used only for its drift check.
 *  - {@link DEPLOY_GAS_ONCHAIN}/{@link DEPLOY_GAS_TOTAL} are the real creation receipts
 *    of the V2 Polygon deploy (2026-11-20; 19,098,446 gas, 5.98 POL at ~313 gwei).
 *    The five smaller contracts match their local measurement to the gas;
 *    GeoRelationalNFT's receipt is 27,125 gas higher (V1: 26,064) — an accounting
 *    difference on the largest constructor, not a code difference.
 *
 * V1's real receipts, for reference: 13,314,897 gas total (2026-06-08).
 */

/**
 * What `pnpm gas:baseline` reproduces locally (in-process hardhat EVM) — the only
 * hand-pinned table. The gas:baseline drift check compares against it; after a
 * contract change, paste the new measurements here and the rest follows.
 */
export const DEPLOY_GAS_LOCAL = {
  DateTime: 208_105n,
  GeoMath: 378_550n,
  NOROSIIcons: 3_918_574n,
  Fumi: 4_670_342n,
  GeoMetadata: 1_808_363n,
  GeoRelationalNFT: 8_087_387n,
} as const;

/**
 * Per-contract deploy gas used as the funding basis: the real receipts of the V2
 * Polygon deploy (see the file header).
 */
export const DEPLOY_GAS_ONCHAIN = {
  DateTime: 208_105n,
  GeoMath: 378_550n,
  NOROSIIcons: 3_918_574n,
  Fumi: 4_670_342n,
  GeoMetadata: 1_808_363n,
  GeoRelationalNFT: 8_114_512n,
};

/** Sum of {@link DEPLOY_GAS_ONCHAIN} — the funding basis used by the deploy-balance guard. */
export const DEPLOY_GAS_TOTAL = Object.values(DEPLOY_GAS_ONCHAIN).reduce((a, b) => a + b, 0n);

/**
 * ≥8 POL guideline for a mainnet deploy: covers the ~19.1M-gas suite up to
 * ~415 gwei (V1's 5 POL covered its 13.31M-gas suite up to ~375 gwei; the suite grew, so the
 * floor grew with it — the V2 deploy cost 5.98 POL at ~313 gwei). Also the HARD floor used when the live fee basis can't be fetched.
 */
export const RECOMMENDED_MAINNET_BALANCE_WEI = 8n * 10n ** 18n;

export type BalanceReason =
  | 'below-projected'
  | 'thin-margin'
  | 'below-guideline'
  | 'cannot-project'
  /** No fee to project with AND no guideline to fall back on: the balance was not checked at all. */
  | 'unverified';

export type BalanceVerdict = {
  level: 'error' | 'warn' | 'ok';
  reasons: BalanceReason[];
  /** `feePerGasWei * DEPLOY_GAS_TOTAL`, or null when the fee basis is unavailable. */
  projectedWei: bigint | null;
};

/**
 * Decide whether a deployer balance is adequate for the 6-contract deploy. Pure
 * (bigint-only) so it is unit-testable without a network, and the ONE place the
 * rule lives: `check-deploy-ready.ts` (preflight) and `deploy.ts` (last-line guard)
 * both act on the verdict and add no network rule of their own.
 *
 * - Every network: a balance below the live projection is an error — the deploy
 *   would run out between its six transactions.
 * - Mainnet only: the 1.5× margin and ≥8 POL guideline warnings (a testnet has no
 *   guideline: faucet funds, a steady fee).
 * - When the fee cannot be fetched there is nothing to project. Mainnet falls back to
 *   the 8 POL guideline as a hard floor; a testnet has no such floor, so it is an
 *   error there — retry with an RPC that answers — rather than a deploy started on a
 *   balance nobody checked.
 *
 * `feePerGasWei` is the conservative FEE-CAP basis — callers resolve it as
 * `feeData.maxFeePerGas ?? feeData.gasPrice ?? null` (EIP-1559 max fee first;
 * it is an upper bound, NOT the exact effective price, which is the safe
 * direction for a funding check). Pass `null` when the fee can't be fetched
 * (e.g. `getFeeData()` threw or returned no usable field).
 */
export function classifyDeployBalance(
  balanceWei: bigint,
  feePerGasWei: bigint | null,
  isMainnet: boolean,
): BalanceVerdict {
  if (feePerGasWei != null && feePerGasWei > 0n) {
    const projectedWei = feePerGasWei * DEPLOY_GAS_TOTAL;
    if (balanceWei < projectedWei) {
      return { level: 'error', reasons: ['below-projected'], projectedWei };
    }
    const reasons: BalanceReason[] = [];
    if (isMainnet) {
      if (balanceWei < (projectedWei * 3n) / 2n) reasons.push('thin-margin');
      if (balanceWei < RECOMMENDED_MAINNET_BALANCE_WEI) reasons.push('below-guideline');
    }
    return { level: reasons.length ? 'warn' : 'ok', reasons, projectedWei };
  }

  if (!isMainnet) {
    return { level: 'error', reasons: ['cannot-project', 'unverified'], projectedWei: null };
  }

  // Fee basis unavailable → fall back to the conservative ≥8 POL guideline as a
  // HARD floor so a degraded RPC can't greenlight an under-funded deploy.
  if (balanceWei < RECOMMENDED_MAINNET_BALANCE_WEI) {
    return { level: 'error', reasons: ['cannot-project', 'below-guideline'], projectedWei: null };
  }
  return { level: 'warn', reasons: ['cannot-project'], projectedWei: null };
}

// ---------------------------------------------------------------------------
// Mainnet RPC rules (Issue #438). Same shape as the balance policy above: pure, no
// I/O, and the ONE place each rule lives — hardhat.config.ts, deploy.ts and
// check-deploy-ready.ts act on them and add no RPC rule of their own.
// ---------------------------------------------------------------------------

/**
 * Throw unless a `--network polygon` command has its own RPC. Called from
 * hardhat.config.ts, so it covers EVERY mainnet command (deploy, re-mint, ownership
 * transfer, a console) — not only the scripts that remember to check.
 *
 * hardhat.config.ts must still give the `polygon` network a `url` (Hardhat rejects the
 * config without one, whatever network is targeted); that placeholder is unroutable, and
 * this guard is what turns "unset" into a clear message instead of a DNS error.
 *
 * The `.env.example` value copied as-is (`…/v2/YOUR-ALCHEMY-KEY`) counts as unset: it
 * would only fail later with the provider's bare "Must be authenticated!".
 */
export function requireMainnetRpcUrl(targetNetwork: string, rpcUrl: string | undefined): void {
  const url = (rpcUrl || '').trim();
  if (targetNetwork === 'polygon' && (!url || url.includes('YOUR-'))) {
    throw new Error(
      '[NOROSI] POLYGON_RPC_URL must be set for every `--network polygon` command ' +
        '(a keyed RPC such as Alchemy for anything that sends transactions; the ' +
        '`YOUR-…` placeholder from .env.example does not count). See Issue #438.',
    );
  }
}

/**
 * True when `url` carries no API key — no `user:password@`, and nothing in its path or
 * query that looks like a key (16+ URL-safe characters: Alchemy `/v2/<key>`, Infura
 * `/v3/<key>`, dRPC `?dkey=<key>`). That is how the keyless public RPCs look, with or
 * without a path (`polygon-bor-rpc.publicnode.com`, `1rpc.io/matic`). They have no uptime
 * guarantee and rate-limit by IP; the deploy is 6 separate transactions, so a limit
 * halfway leaves orphaned contracts.
 *
 * A heuristic over the URL's shape, so callers WARN on it, never block. Known misses,
 * left as they are on purpose:
 * - a private node on a bare host, or a key carried in the host name, reads as keyless
 *   (a spurious warning);
 * - a public RPC whose path is a long slug or a shared public key reads as keyed (no
 *   warning). Requiring a digit in the key would catch slugs, but a few percent of real
 *   Alchemy keys have none and would then be warned about.
 * An unparsable URL is not this function's problem (the provider rejects it): false.
 */
export function isKeylessRpcUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  return !/[A-Za-z0-9_-]{16,}/.test(parsed.pathname + parsed.search);
}

/** The one warning text for {@link isKeylessRpcUrl}, shared by preflight and deploy. */
export const KEYLESS_RPC_WARNING =
  'POLYGON_RPC_URL has no API key in it (a keyless public RPC?). ' +
  'Use a keyed RPC such as Alchemy for a mainnet deploy: a rate limit between the 6 transactions leaves orphaned contracts.';
