/**
 * Issue #227 — reproducible 6-contract deploy-gas baseline.
 *
 * Deploys the full production suite (DateTime → GeoMath → GeoMetadata →
 * NOROSIFont → Fumi → GeoRelationalNFT) to the in-process `hardhat` network in
 * production order and prints each contract's `gasUsed`, the total, and a POL
 * cost projection across a range of effective gas prices. Then compares the
 * measured gas to the pinned on-chain figures in `deploy-gas.ts` and prints a
 * soft `DRIFT`/`OK` line.
 *
 * Deterministic — no funds, no secrets, no RPC. The four zero-arg helpers match
 * the pinned receipts to the gas; `Fumi`/`GeoRelationalNFT` carry constructor-arg
 * calldata that shifts by at most a few hundred gas with the local CREATE
 * addresses, which the drift tolerance ignores. This is a coarse "did something
 * notable move?" nudge, NOT a precise regression detector — `git diff` on the
 * `.sol` files is the exact accounting.
 *
 * Run (no env, no --network):
 *   pnpm --filter @geo-nft/contracts gas:baseline
 *   # or: npx hardhat run scripts/gas-baseline.ts
 *
 * Refuses to run on any `--network` other than the in-process `hardhat` network:
 * it sends real deploy txs, so a funded `npx hardhat --network polygon run …`
 * would deploy the suite to Polygon for real.
 */
import hre, { ethers } from 'hardhat';
import type { ContractFactory } from 'ethers';
import { DEPLOY_GAS_LOCAL, DEPLOY_GAS_TOTAL } from './deploy-gas';

// Mainnet chainName — reproduces the pinned GeoRelationalNFT figure exactly
// (the Amoy "amoy" value is 36 gas lower; see deploy-gas.ts).
const CHAIN_NAME = 'polygon';
const ROYALTY_BPS = 250;

// Coarse threshold that ignores the constructor-arg calldata difference between
// local CREATE addresses and the real chain (~tens of gas in practice). Raise
// only if a legitimate first run reports a larger benign delta.
const DRIFT_TOLERANCE = 500n;

// Effective gas prices (gwei) for the cost projection. 25 = Polygon min priority
// floor; 78 ≈ Amoy launch; 314 ≈ Mainnet launch; 500 = congestion headroom.
const GWEI_POINTS = [25, 75, 78, 150, 314, 500];

type ContractName = keyof typeof DEPLOY_GAS_LOCAL;

async function deployAndMeasure(
  name: ContractName,
  factory: ContractFactory,
  args: unknown[],
): Promise<{ address: string; gas: bigint }> {
  const c = await factory.deploy(...args);
  await c.waitForDeployment();
  const receipt = await c.deploymentTransaction()!.wait();
  if (!receipt) throw new Error(`[gas-baseline] null deploy receipt for ${name}`);
  return { address: await c.getAddress(), gas: receipt.gasUsed };
}

function fmt(n: bigint): string {
  return n.toLocaleString('en-US');
}

async function main() {
  // Safety: this script DEPLOYS all 6 contracts. It is only meaningful — and only
  // safe — on the in-process `hardhat` network (deterministic accounts, fake
  // funds). Hardhat's global `--network` flag also applies to `hardhat run`, so
  // `npx hardhat --network polygon run scripts/gas-baseline.ts` with a funded
  // PRIVATE_KEY would deploy the suite to Polygon for real. Fail fast unless we
  // are on the in-process network — run via `pnpm gas:baseline` (no --network).
  if (hre.network.name !== 'hardhat') {
    throw new Error(
      `[gas-baseline] refusing to run on --network ${hre.network.name}: this script deploys all 6 ` +
        `contracts and is only safe on the in-process 'hardhat' network. Run \`pnpm gas:baseline\` ` +
        `(no --network) — it measures gas locally with no funds/secrets/RPC.`,
    );
  }

  console.log('\n' + '='.repeat(70));
  console.log('Issue #227 — 6-contract deploy gas baseline (in-process hardhat)');
  console.log('='.repeat(70));

  // Three distinct non-zero EOAs: deployer + a signer + a royalty receiver, so
  // the GeoRelationalNFT constructor's two fresh non-zero SSTOREs match the
  // production gas (a zero address would skew the slot cost).
  const [, signer, royalty] = await ethers.getSigners();

  const dateTime = await deployAndMeasure(
    'DateTime',
    await ethers.getContractFactory('DateTime'),
    [],
  );
  const geoMath = await deployAndMeasure('GeoMath', await ethers.getContractFactory('GeoMath'), []);
  const geoMetadata = await deployAndMeasure(
    'GeoMetadata',
    await ethers.getContractFactory('GeoMetadata'),
    [],
  );
  const norosiFont = await deployAndMeasure(
    'NOROSIFont',
    await ethers.getContractFactory('NOROSIFont'),
    [],
  );
  const fumi = await deployAndMeasure('Fumi', await ethers.getContractFactory('Fumi'), [
    dateTime.address,
    norosiFont.address,
  ]);
  const geoNFT = await deployAndMeasure(
    'GeoRelationalNFT',
    await ethers.getContractFactory('GeoRelationalNFT'),
    [
      fumi.address,
      geoMath.address,
      geoMetadata.address,
      CHAIN_NAME,
      signer.address,
      royalty.address,
      ROYALTY_BPS,
    ],
  );

  const measured: Record<ContractName, bigint> = {
    DateTime: dateTime.gas,
    GeoMath: geoMath.gas,
    GeoMetadata: geoMetadata.gas,
    NOROSIFont: norosiFont.gas,
    Fumi: fumi.gas,
    GeoRelationalNFT: geoNFT.gas,
  };

  const order: ContractName[] = [
    'DateTime',
    'GeoMath',
    'GeoMetadata',
    'NOROSIFont',
    'Fumi',
    'GeoRelationalNFT',
  ];
  const total = order.reduce((acc, n) => acc + measured[n], 0n);

  console.log('\nPer-contract deploy gas:');
  console.log('  ' + 'Contract'.padEnd(18) + 'gasUsed'.padStart(12) + '   % of total');
  for (const n of order) {
    const pct = total === 0n ? 0 : Number((measured[n] * 10000n) / total) / 100;
    console.log('  ' + n.padEnd(18) + fmt(measured[n]).padStart(12) + `   ${pct.toFixed(1)}%`);
  }
  console.log('  ' + 'TOTAL'.padEnd(18) + fmt(total).padStart(12));

  console.log(
    `\nLocal measured total: ${fmt(total)} gas  |  on-chain Polygon funding basis: ` +
      `${fmt(DEPLOY_GAS_TOTAL)} gas (GeoRelationalNFT measures ~${fmt(DEPLOY_GAS_TOTAL - total)} ` +
      `lower in the in-process EVM — see deploy-gas.ts; fund off the on-chain basis).`,
  );

  console.log(
    '\nCost projection on the on-chain funding basis — total gas × effective gas price (EIP-1559 base + priority):',
  );
  for (const gwei of GWEI_POINTS) {
    const pol = ethers.formatEther(DEPLOY_GAS_TOTAL * BigInt(gwei) * 10n ** 9n);
    console.log('  ' + `${gwei} gwei`.padEnd(12) + `≈ ${Number(pol).toFixed(4)} POL`);
  }

  console.log('\nDrift vs local baseline (deploy-gas.ts → DEPLOY_GAS_LOCAL):');
  let drifted = false;
  for (const n of order) {
    const pinned = DEPLOY_GAS_LOCAL[n];
    const delta = measured[n] - pinned;
    const abs = delta < 0n ? -delta : delta;
    if (abs > DRIFT_TOLERANCE) {
      drifted = true;
      console.log(
        `  DRIFT: ${n} pinned ${fmt(pinned)} → local ${fmt(measured[n])} (Δ${fmt(delta)})`,
      );
    }
  }
  const localTotal = order.reduce((acc, n) => acc + DEPLOY_GAS_LOCAL[n], 0n);
  console.log(
    drifted
      ? `  ⚠️  Drift exceeds ±${DRIFT_TOLERANCE} gas vs the local baseline — investigate before re-pinning (total Δ${fmt(total - localTotal)}).`
      : `  OK — all contracts within ±${DRIFT_TOLERANCE} gas of the local baseline (total Δ${fmt(total - localTotal)}).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
