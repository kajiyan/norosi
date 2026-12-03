/**
 * Issue #125 — env-independent smoke for Hardhat + ts-node + TypeScript 6
 * default-import-of-CJS runtime interop.
 *
 * Purpose:
 *   Validates that `import hre from 'hardhat'` (default-import of a CJS
 *   package) resolves correctly under TS 6.0.3 + module:"commonjs" +
 *   moduleResolution:"bundler". Production scripts (deploy.ts,
 *   verify-contracts.ts, check-deploy-ready.ts) all use this pattern, so a
 *   regression here would silently break deployment without showing in
 *   `pnpm contracts:test`.
 *
 * Run:
 *   pnpm --filter @geo-nft/contracts exec hardhat run \
 *     scripts/smoke-hardhat-runtime.ts --network hardhat
 *
 * No env vars required (`--network hardhat` uses built-in accounts).
 */
import hre from 'hardhat';
import { ethers } from 'hardhat';

async function main() {
  console.log('network:', hre.network.name);
  const signers = await ethers.getSigners();
  console.log('signer[0]:', await signers[0].getAddress());
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
