/**
 * Issue #227 — single source of truth for the 6-contract deploy gas baseline
 * and the mainnet deploy-balance policy.
 *
 * Side-effect-free (no `main()`, no I/O, no ethers/hardhat import) so it can be
 * imported by `scripts/gas-baseline.ts`, `scripts/deploy.ts`,
 * `scripts/check-deploy-ready.ts`, and `test/deploy-gas.test.ts` without any of
 * the module-scope deploy/guard side effects those scripts carry.
 *
 * The figures are pinned from the REAL on-chain creation receipts of the Polygon
 * Mainnet launch (2026-06-08, deployer 0x19C5…62daAA), pulled via Etherscan v2
 * `getcontractcreation` → `eth_getTransactionReceipt`, under the fixed compiler
 * settings (solc 0.8.24 / optimizer runs 75 / viaIR / cancun / bytecodeHash none).
 *
 * Two baselines are pinned because the in-process hardhat EVM and Polygon do not
 * charge identical gas for the largest deploy:
 *  - The four zero-arg helper contracts are byte-identical init code and `Fumi`
 *    matched its receipt exactly — `pnpm gas:baseline` reproduces all five to the
 *    gas on every network.
 *  - `GeoRelationalNFT` measures ~26k gas (~0.2% of the suite total) LOWER in the
 *    in-process hardhat EVM than the real Polygon receipt. This is an accounting
 *    difference on the largest constructor, NOT a code difference: its creation
 *    bytecode is a byte-exact prefix of the deployed 0xCD33 creation tx input and
 *    its runtime bytecode is identical (verified on-chain), and the gap is
 *    independent of the constructor arg values (confirmed by deploying with the
 *    exact Mainnet args locally).
 *
 * So {@link DEPLOY_GAS_ONCHAIN}/{@link DEPLOY_GAS_TOTAL} are the real Polygon cost
 * — the safe funding basis used by the deploy-balance guard and DEPLOYMENT.md §1.1
 * — while {@link DEPLOY_GAS_LOCAL} is what `gas:baseline` reproduces locally, used
 * only for its drift check. The Amoy receipts differ from Mainnet only on
 * GeoRelationalNFT, by 36 gas (the "amoy"→"polygon" chainName-length delta).
 */

/**
 * Per-contract deploy gas from the real Polygon Mainnet launch creation receipts
 * (2026-06-08) — the authoritative, safe funding basis.
 */
export const DEPLOY_GAS_ONCHAIN = {
  DateTime: 208_105n,
  GeoMath: 180_712n,
  GeoMetadata: 1_443_713n,
  NOROSIFont: 1_576_415n,
  Fumi: 4_357_735n,
  GeoRelationalNFT: 5_548_217n,
} as const;

/** Sum of {@link DEPLOY_GAS_ONCHAIN} — the funding basis used by the deploy-balance guard. */
export const DEPLOY_GAS_TOTAL = 13_314_897n;

/**
 * What `pnpm gas:baseline` reproduces locally (in-process hardhat EVM): equal to
 * the on-chain receipts for the five helper contracts, with GeoRelationalNFT ~26k
 * lower (see the file header). Used only for the gas:baseline drift check so it
 * reports OK against the current source.
 */
export const DEPLOY_GAS_LOCAL = {
  DateTime: 208_105n,
  GeoMath: 180_712n,
  GeoMetadata: 1_443_713n,
  NOROSIFont: 1_576_415n,
  Fumi: 4_357_735n,
  GeoRelationalNFT: 5_522_153n,
} as const;

/**
 * ≥5 POL guideline for a mainnet deploy: covers the ~13.31M-gas suite up to
 * ~375 gwei. Also the HARD floor used when the live fee basis can't be fetched.
 */
export const RECOMMENDED_MAINNET_BALANCE_WEI = 5n * 10n ** 18n;

export type BalanceReason =
  | 'below-projected'
  | 'thin-margin'
  | 'below-guideline'
  | 'cannot-project';

export type BalanceVerdict = {
  level: 'error' | 'warn' | 'ok';
  reasons: BalanceReason[];
  /** `feePerGasWei * DEPLOY_GAS_TOTAL`, or null when the fee basis is unavailable. */
  projectedWei: bigint | null;
};

/**
 * Decide whether a mainnet deployer balance is adequate for the 6-contract
 * deploy. Pure (bigint-only) so it is unit-testable without a network.
 *
 * `feePerGasWei` is the conservative FEE-CAP basis — callers resolve it as
 * `feeData.maxFeePerGas ?? feeData.gasPrice ?? null` (EIP-1559 max fee first;
 * it is an upper bound, NOT the exact effective price, which is the safe
 * direction for a funding check). Pass `null` when the fee can't be fetched
 * (e.g. `getFeeData()` threw or returned no usable field).
 */
export function classifyMainnetBalance(
  balanceWei: bigint,
  feePerGasWei: bigint | null,
): BalanceVerdict {
  if (feePerGasWei != null && feePerGasWei > 0n) {
    const projectedWei = feePerGasWei * DEPLOY_GAS_TOTAL;
    if (balanceWei < projectedWei) {
      return { level: 'error', reasons: ['below-projected'], projectedWei };
    }
    const reasons: BalanceReason[] = [];
    if (balanceWei < (projectedWei * 3n) / 2n) reasons.push('thin-margin');
    if (balanceWei < RECOMMENDED_MAINNET_BALANCE_WEI) reasons.push('below-guideline');
    return { level: reasons.length ? 'warn' : 'ok', reasons, projectedWei };
  }

  // Fee basis unavailable → fall back to the conservative ≥5 POL guideline as a
  // HARD floor so a degraded RPC can't greenlight an under-funded deploy.
  if (balanceWei < RECOMMENDED_MAINNET_BALANCE_WEI) {
    return { level: 'error', reasons: ['cannot-project', 'below-guideline'], projectedWei: null };
  }
  return { level: 'warn', reasons: ['cannot-project'], projectedWei: null };
}
