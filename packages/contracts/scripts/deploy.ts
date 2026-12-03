import hre, { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';
import {
  DEPLOY_GAS_TOTAL,
  RECOMMENDED_MAINNET_BALANCE_WEI,
  classifyMainnetBalance,
} from './deploy-gas';

// Chain name mapping for external URL in tokenURI metadata
const CHAIN_NAMES: Record<string, string> = {
  amoy: 'amoy',
  polygon: 'polygon',
  sepolia: 'sepolia',
  hardhat: 'amoy',
  localhost: 'amoy',
};

async function main() {
  console.log('\n' + '='.repeat(70));
  console.log('🚀 GEORELATIONAL NFT DEPLOYMENT SCRIPT');
  console.log('='.repeat(70));

  const networkName = hre.network.name;

  // hardhat.config.ts maps PRIVATE_KEY into `accounts` ONLY for
  // sepolia / polygon / amoy. The `hardhat` (in-process) and `localhost`
  // networks omit `accounts` and therefore use hardhat's default test
  // mnemonic regardless of PRIVATE_KEY. Treat those two as "local dev"
  // and skip the PRIVATE_KEY-derived deployer flow entirely.
  const isLocalDevNetwork = networkName === 'hardhat' || networkName === 'localhost';

  // Issue #151 + PR #152 review feedback: on PRIVATE_KEY-authoritative
  // networks, validate INITIAL_AUTHORIZED_SIGNER BEFORE touching the RPC
  // provider. Hardhat's `ethers.getSigners()` calls
  // `provider.listAccounts()` under the hood, which opens an RPC
  // connection — on `--network polygon` with a misconfigured/unreachable
  // RPC, that crashes the script with `ENOTFOUND` BEFORE the env-only
  // guard can fire. We instead derive the deployer address locally via
  // secp256k1 (`new ethers.Wallet(privateKey)` is pure crypto, no
  // provider), run the guard, then bind the RPC-attached signer for the
  // actual deploy work.
  //
  // The guard is env-only so failing here costs zero gas. Putting it
  // after any contract deploy used to burn ~7–8M mainnet gas on orphan
  // contracts when the env var was missing; matches the partial-deploy
  // foot-gun class hardened against in Issue #142.
  //
  // For local dev (hardhat / localhost) we use hardhat's default test
  // accounts directly via getSigners()[0] — PRIVATE_KEY is NOT required.
  // This restores the pre-#151 `pnpm deploy` / `pnpm deploy:localhost`
  // flow that codex review #3 flagged.
  // Issue #153: Ledger (hardware-wallet) mode. When LEDGER_ACCOUNT (a public
  // address) is set on a real network, the deployer is that address and signing
  // happens on the device — no PRIVATE_KEY on disk. Resolution is RPC-independent
  // (just an address string); the device is touched only at factory.deploy().
  const ledgerAccountRaw = (process.env.LEDGER_ACCOUNT || '').trim();
  const useLedger = !isLocalDevNetwork && ledgerAccountRaw !== '';

  let deployerAddress: string;
  if (isLocalDevNetwork) {
    const [localDeployer] = await ethers.getSigners();
    if (!localDeployer) {
      throw new Error(
        `[NOROSI] No signer available on --network ${networkName}. ` +
          `Start a local node (\`npx hardhat node\`) or use --network hardhat.`,
      );
    }
    deployerAddress = await localDeployer.getAddress();
  } else if (useLedger) {
    if (!ethers.isAddress(ledgerAccountRaw)) {
      throw new Error(`[NOROSI] LEDGER_ACCOUNT is not a valid address: '${ledgerAccountRaw}'`);
    }
    deployerAddress = ethers.getAddress(ledgerAccountRaw); // checksummed
    console.log('   Signing mode: Ledger hardware wallet (no PRIVATE_KEY on disk)');
  } else {
    if (!process.env.PRIVATE_KEY) {
      throw new Error('[NOROSI] PRIVATE_KEY environment variable is not set');
    }
    try {
      deployerAddress = new ethers.Wallet(process.env.PRIVATE_KEY).address;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(
        `[NOROSI] PRIVATE_KEY is malformed (must be 0x followed by 64 hex chars): ${msg}`,
      );
    }
  }
  const isMainnet = networkName === 'polygon';
  const initialSignerRaw = (process.env.INITIAL_AUTHORIZED_SIGNER || '').trim();

  // Polygon-only: env var must be set. On non-polygon networks we fall back
  // to the deployer EOA so existing Amoy / hardhat / localhost workflows don't
  // need to provide it.
  if (isMainnet && !initialSignerRaw) {
    throw new Error(
      '[NOROSI] INITIAL_AUTHORIZED_SIGNER must be set for polygon (mainnet) deploys. ' +
        'It must be a wallet distinct from the deployer EOA to separate owner from backend signer. ' +
        'See Issue #151.',
    );
  }

  // Universal: if INITIAL_AUTHORIZED_SIGNER is set on ANY network, it must
  // be a valid non-zero address — otherwise a typo on Amoy (e.g. accidentally
  // exported as `garbage`, `0x0000...0000`, or a truncated hex string) burns
  // ~7-8M gas across the 5 prerequisite contracts before the GeoRelationalNFT
  // constructor reverts on-chain or the ABI encoder throws. Same partial-deploy
  // foot-gun class the polygon guard prevents. Skipping this gate on
  // non-polygon networks meant the format check only ran on polygon — i.e.
  // exactly where it was already documented to be required.
  if (initialSignerRaw) {
    if (!ethers.isAddress(initialSignerRaw) || initialSignerRaw === ethers.ZeroAddress) {
      throw new Error(
        `[NOROSI] INITIAL_AUTHORIZED_SIGNER must be a valid non-zero address. Got: '${initialSignerRaw}'.`,
      );
    }
  }

  // Polygon-only: must be distinct from deployer EOA. On Amoy / dev networks
  // we deliberately allow `INITIAL_AUTHORIZED_SIGNER == deployer` so a single
  // wallet can act as both for convenience.
  if (isMainnet && initialSignerRaw.toLowerCase() === deployerAddress.toLowerCase()) {
    throw new Error(
      '[NOROSI] INITIAL_AUTHORIZED_SIGNER must NOT equal the deployer EOA on polygon. ' +
        'The whole point of this constructor arg is to physically separate owner (deployer) ' +
        'from backend signer (warm key). Set a distinct address. See Issue #151.',
    );
  }

  const initialAuthorizedSigner = initialSignerRaw || deployerAddress;

  // Issue #187: ERC-2981 default royalty (signaling). ROYALTY_RECEIVER is the
  // royalty payout address (a treasury/Safe), explicitly distinct from owner()
  // and the backend signer — it is NEVER defaulted to owner(). ROYALTY_BPS is
  // basis points (default 250 = 2.5%). Validated env-only (before any gas) and
  // threaded into the GeoRelationalNFT constructor + manifest.
  const royaltyReceiverRaw = (process.env.ROYALTY_RECEIVER || '').trim();
  const royaltyBpsRaw = (process.env.ROYALTY_BPS || '250').trim();

  // Polygon-only: receiver must be set (mirror INITIAL_AUTHORIZED_SIGNER).
  if (isMainnet && !royaltyReceiverRaw) {
    throw new Error(
      '[NOROSI] ROYALTY_RECEIVER must be set for polygon (mainnet) deploys. It is the ' +
        'ERC-2981 royalty payout address (a treasury/Safe), distinct from owner() and the ' +
        'backend signer. See Issue #187.',
    );
  }
  // Universal: when set, must be a valid non-zero address.
  if (
    royaltyReceiverRaw &&
    (!ethers.isAddress(royaltyReceiverRaw) || royaltyReceiverRaw === ethers.ZeroAddress)
  ) {
    throw new Error(
      `[NOROSI] ROYALTY_RECEIVER must be a valid non-zero address. Got: '${royaltyReceiverRaw}'.`,
    );
  }
  // Polygon-only: receiver must be DISTINCT from the deployer EOA (owner at
  // construction) and the backend signer. Sending creator earnings to the
  // soon-discarded deployer key or the warm signing key is the misconfiguration the
  // #187 docs/error promise to prevent — enforce it, mirroring the signer guard.
  if (isMainnet && royaltyReceiverRaw) {
    if (royaltyReceiverRaw.toLowerCase() === deployerAddress.toLowerCase()) {
      throw new Error(
        '[NOROSI] ROYALTY_RECEIVER must NOT equal the deployer EOA on polygon — set the ' +
          'treasury/Safe payout address, not the soon-discarded deployer key. See Issue #187.',
      );
    }
    if (royaltyReceiverRaw.toLowerCase() === initialAuthorizedSigner.toLowerCase()) {
      throw new Error(
        '[NOROSI] ROYALTY_RECEIVER must NOT equal the backend signer (authorizedSigner) on ' +
          'polygon — royalties must not flow to the warm signing key. See Issue #187.',
      );
    }
  }
  // Basis points 0..10000 (ERC-2981 range). NOTE: 10000 (100%) is contract-valid
  // but Manifold's Royalty Engine rejects amount >= salePrice — keep well below
  // 10000 (default 250). See Issue #187 / DEPLOYMENT.md.
  const royaltyBps = Number(royaltyBpsRaw);
  if (!Number.isInteger(royaltyBps) || royaltyBps < 0 || royaltyBps > 10000) {
    throw new Error(`[NOROSI] ROYALTY_BPS must be an integer 0..10000. Got: '${royaltyBpsRaw}'.`);
  }
  // On testnet/dev, fall back to the deployer as receiver so existing flows work.
  const royaltyReceiver = royaltyReceiverRaw || deployerAddress;

  // Issue #188: creator-fee enforcement decision gate (env-only, before any gas).
  // Mirrors check-deploy-ready.ts so a direct `deploy:polygon` (which skips
  // check:polygon) still fails fast. See CREATOR_FEE_ENFORCEMENT.md.
  const enforcementDecision = (process.env.ENFORCEMENT_DECISION || '').trim();
  const VALID_ENFORCEMENT = ['enforce', 'no-enforce'];
  if (isMainnet && !enforcementDecision) {
    throw new Error(
      `[NOROSI] ENFORCEMENT_DECISION must be set for polygon (mainnet) deploys (${VALID_ENFORCEMENT.join(' | ')}). See Issue #188.`,
    );
  }
  if (enforcementDecision && !VALID_ENFORCEMENT.includes(enforcementDecision)) {
    throw new Error(
      `[NOROSI] ENFORCEMENT_DECISION must be one of ${VALID_ENFORCEMENT.join(' | ')}. Got: '${enforcementDecision}'.`,
    );
  }
  // Vanilla build (no ERC721-C — Issue B): block `enforce` so we never ship a
  // contract that claims enforcement it can't perform. Relax when Issue B lands.
  if (isMainnet && enforcementDecision === 'enforce') {
    throw new Error(
      "[NOROSI] ENFORCEMENT_DECISION='enforce' but this build has no on-chain enforcement (ERC721-C — Issue B). " +
        'Set no-enforce or land the enforcement build first. See CREATOR_FEE_ENFORCEMENT.md.',
    );
  }

  // === RPC-bound configuration starts here. ===
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  console.log('\n📋 Deployment Configuration:');
  console.log('   Network:', networkName);
  console.log('   Chain ID:', network.chainId);
  console.log('   Deployer:', deployerAddress);

  // Sanity (non-local-dev networks): the hardhat-bound signer must match the
  // expected deployer — in PRIVATE_KEY mode the key-derived address, in Ledger
  // mode the configured LEDGER_ACCOUNT. Skip on hardhat / localhost, where
  // getSigners()[0] is the canonical deployer (hardhat.config.ts omits both
  // `accounts` and `ledgerAccounts` for those).
  if (!isLocalDevNetwork) {
    const hardhatSignerAddress = await deployer.getAddress();
    if (hardhatSignerAddress.toLowerCase() !== deployerAddress.toLowerCase()) {
      const expected = useLedger
        ? `LEDGER_ACCOUNT (${deployerAddress})`
        : `PRIVATE_KEY-derived address (${deployerAddress})`;
      throw new Error(
        `[NOROSI] Internal: hardhat signer (${hardhatSignerAddress}) does not match ` +
          `${expected}. Check hardhat.config.ts ${useLedger ? 'ledgerAccounts' : 'accounts'} mapping.`,
      );
    }
  }

  // Issue #151 + PR #152 codex review #4: INITIAL_AUTHORIZED_SIGNER must be an EOA.
  // Both signedMint code paths use `ECDSA.recover(digest, signature)` and compare
  // the recovered address to `authorizedSigner`. A contract address (Safe
  // multisig, ERC-4337 wallet, etc.) has no associated secp256k1 private key,
  // so no ECDSA signature can ever recover to that address — the launch would
  // succeed but every signed-mint request would return InvalidSignature forever
  // (until owner runs `setAuthorizedSigner(<EOA>)`). The runbook explicitly
  // separates owner = cold/Safe from signer = warm EOA, so guard against a
  // human paste-mistake that pairs them. Run this BEFORE the balance check
  // (structural misconfiguration is more fundamental than an under-funded
  // account) and BEFORE the first factory.deploy() call (zero gas spent on a
  // misconfigured launch). Skip when `initialSignerRaw` is empty — fallback
  // uses the deployer EOA, which is structurally an EOA (derived from
  // PRIVATE_KEY or hardhat's default mnemonic).
  if (initialSignerRaw) {
    const codeAtSigner = await ethers.provider.getCode(initialSignerRaw);
    if (codeAtSigner !== '0x') {
      throw new Error(
        `[NOROSI] INITIAL_AUTHORIZED_SIGNER (${initialSignerRaw}) is a contract address, not an EOA. ` +
          `The signed-mint check uses ECDSA.recover, which can only verify signatures from EOAs. ` +
          `Use an externally-owned account whose private key will be stored as the backend ` +
          `SIGNER_PRIVATE_KEY. See Issue #151 / packages/infra/DEPLOYMENT.md → "Signer rotation".`,
      );
    }
  }

  const balance = await ethers.provider.getBalance(deployerAddress);
  console.log('   Balance:', ethers.formatEther(balance), 'ETH');

  if (balance === 0n) {
    throw new Error('❌ Deployer account has zero balance!');
  }

  // Issue #227: last-line gas-aware balance guard for direct `deploy:polygon`
  // (which skips `check:polygon`). Mirrors the preflight via the SAME shared
  // helper so a mainnet deploy can't start under-funded and orphan the first
  // contracts mid-sequence. Resolve the conservative FEE-CAP basis (EIP-1559
  // maxFeePerGas first); leave null if getFeeData() throws so the verdict still
  // runs through the cannot-project hard floor.
  if (isMainnet) {
    let feePerGas: bigint | null = null;
    try {
      const feeData = await ethers.provider.getFeeData();
      feePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? null;
    } catch {
      feePerGas = null;
    }
    const verdict = classifyMainnetBalance(balance, feePerGas);
    const balPol = ethers.formatEther(balance);
    const projPol = verdict.projectedWei !== null ? ethers.formatEther(verdict.projectedWei) : null;
    const feeGwei = feePerGas !== null ? (Number(feePerGas) / 1e9).toFixed(2) : null;
    const guidePol = ethers.formatEther(RECOMMENDED_MAINNET_BALANCE_WEI);

    if (verdict.level === 'error') {
      const detail = verdict.reasons.includes('below-projected')
        ? `~${DEPLOY_GAS_TOTAL.toString()} gas × ${feeGwei} gwei fee cap ≈ ${projPol} POL (upper-bound projection)`
        : `the fee/gas price is unavailable and the balance is below the ${guidePol} POL guideline`;
      throw new Error(
        `[NOROSI] Insufficient balance for the 6-contract deploy: have ${balPol} POL; ${detail}. ` +
          `Fund more (or wait for lower gas) and re-run. See packages/contracts/DEPLOYMENT.md §1.1. (Issue #227)`,
      );
    }
    if (verdict.level === 'warn') {
      console.warn(
        `   ⚠️  Thin deploy-funding margin: balance ${balPol} POL` +
          (projPol !== null ? ` vs ~${projPol} POL projected at ${feeGwei} gwei fee cap` : '') +
          `. Recommend ≥ ${guidePol} POL — gas can rise across the 6 sequential txs. See DEPLOYMENT.md §1.1.`,
      );
    }
  }

  console.log('\n⏳ Deploying contracts...\n');

  // Deploy DateTime
  console.log('📅 Deploying DateTime Library...');
  const DateTimeFactory = await ethers.getContractFactory('DateTime');
  const dateTime = await DateTimeFactory.deploy();
  await dateTime.waitForDeployment();
  const dateTimeAddress = await dateTime.getAddress();
  console.log('   ✅ DateTime:', dateTimeAddress);

  // Deploy GeoMath
  console.log('\n📐 Deploying GeoMath Contract...');
  const GeoMathFactory = await ethers.getContractFactory('GeoMath');
  const geoMath = await GeoMathFactory.deploy();
  await geoMath.waitForDeployment();
  const geoMathAddress = await geoMath.getAddress();
  console.log('   ✅ GeoMath:', geoMathAddress);

  // Deploy GeoMetadata
  console.log('\n📊 Deploying GeoMetadata Contract...');
  const GeoMetadataFactory = await ethers.getContractFactory('GeoMetadata');
  const geoMetadata = await GeoMetadataFactory.deploy();
  await geoMetadata.waitForDeployment();
  const geoMetadataAddress = await geoMetadata.getAddress();
  console.log('   ✅ GeoMetadata:', geoMetadataAddress);

  // Deploy NOROSIFont
  console.log('\n🔤 Deploying NOROSIFont Contract...');
  const NOROSIFontFactory = await ethers.getContractFactory('NOROSIFont');
  const norosiFont = await NOROSIFontFactory.deploy();
  await norosiFont.waitForDeployment();
  const norosiFontAddress = await norosiFont.getAddress();
  console.log('   ✅ NOROSIFont:', norosiFontAddress);

  // Deploy Fumi
  console.log('\n🌊 Deploying Fumi Contract...');
  const FumiFactory = await ethers.getContractFactory('Fumi');
  const fumi = await FumiFactory.deploy(dateTimeAddress, norosiFontAddress);
  await fumi.waitForDeployment();
  const fumiAddress = await fumi.getAddress();
  console.log('   ✅ Fumi:', fumiAddress);

  // Deploy GeoRelationalNFT
  const chainName = CHAIN_NAMES[networkName] || 'amoy';
  console.log('\n🌍 Deploying GeoRelationalNFT...');
  console.log('   Chain Name:', chainName);
  console.log('   Authorized Signer:', initialAuthorizedSigner);
  console.log('   Royalty:', royaltyReceiver, `(${royaltyBps} bps)`);
  const GeoRelationalNFTFactory = await ethers.getContractFactory('GeoRelationalNFT');
  const geoNFT = await GeoRelationalNFTFactory.deploy(
    fumiAddress,
    geoMathAddress,
    geoMetadataAddress,
    chainName,
    initialAuthorizedSigner,
    royaltyReceiver,
    royaltyBps,
  );
  await geoNFT.waitForDeployment();
  const geoNFTAddress = await geoNFT.getAddress();
  console.log('   ✅ GeoRelationalNFT:', geoNFTAddress);

  // Issue #153 Phase 4: record the GeoRelationalNFT deployment block so the
  // prod-only admin-event poller (functions/authorized-signer-monitor) has a
  // first-run MONITOR_START_BLOCK source. sst.config.ts reads `blockNumber`
  // from this manifest at deploy time (the prod cursor starts here, not at 0 —
  // which would exceed the eth_getLogs range cap — nor at head, which would
  // miss a rotation between deploy and the first poll).
  const geoNFTDeployTx = geoNFT.deploymentTransaction();
  const geoNFTReceipt = geoNFTDeployTx ? await geoNFTDeployTx.wait() : null;
  const geoNFTBlockNumber = geoNFTReceipt?.blockNumber ?? null;
  console.log('   📦 GeoRelationalNFT deploy block:', geoNFTBlockNumber);

  // Issue #153 Phase 4: on Mainnet the admin-event poller's MONITOR_START_BLOCK
  // comes from this manifest field, so fail fast HERE rather than letting a null
  // surface much later as a confusing cross-package SST throw during the poller
  // deploy. (Testnets without the poller tolerate a null.)
  if (
    isMainnet &&
    (geoNFTBlockNumber === null || !Number.isInteger(geoNFTBlockNumber) || geoNFTBlockNumber <= 0)
  ) {
    throw new Error(
      '[NOROSI] Could not capture the GeoRelationalNFT deploy blockNumber (needed for the ' +
        'admin-event poller cursor). The manifest would be unusable — re-run the deploy or ' +
        'capture the block manually. See Issue #153 Phase 4.',
    );
  }

  // Save deployment info
  const deploymentInfo = {
    network: networkName,
    chainId: Number(network.chainId),
    deployer: deployerAddress,
    timestamp: new Date().toISOString(),
    contracts: {
      DateTime: dateTimeAddress,
      GeoMath: geoMathAddress,
      GeoMetadata: geoMetadataAddress,
      NOROSIFont: norosiFontAddress,
      Fumi: fumiAddress,
      GeoRelationalNFT: geoNFTAddress,
    },
    authorizedSigner: initialAuthorizedSigner,
    royaltyReceiver,
    royaltyBps,
    creatorFeeEnforcementDecision: enforcementDecision || null, // Issue #188
    blockNumber: geoNFTBlockNumber,
  };

  console.log('\n' + '='.repeat(70));
  console.log('✅ DEPLOYMENT COMPLETE!');
  console.log('='.repeat(70));
  console.log('\n📝 Contract Addresses:');
  console.log('   DateTime:          ', dateTimeAddress);
  console.log('   GeoMath:           ', geoMathAddress);
  console.log('   GeoMetadata:       ', geoMetadataAddress);
  console.log('   NOROSIFont:        ', norosiFontAddress);
  console.log('   Fumi:              ', fumiAddress);
  console.log('   GeoRelationalNFT:  ', geoNFTAddress);

  const outputDir = path.join(__dirname, '..', 'deployments');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const filepath = path.join(outputDir, `deployment-${networkName}-latest.json`);
  fs.writeFileSync(filepath, JSON.stringify(deploymentInfo, null, 2));
  console.log('\n💾 Saved to:', filepath);

  console.log('\n🔍 Verify with:');
  console.log(`   pnpm verify:${networkName}`);
  console.log('   Or manually:');
  console.log(`   npx hardhat verify --network ${networkName} ${dateTimeAddress}`);
  console.log(`   npx hardhat verify --network ${networkName} ${geoMathAddress}`);
  console.log(`   npx hardhat verify --network ${networkName} ${geoMetadataAddress}`);
  console.log(`   npx hardhat verify --network ${networkName} ${norosiFontAddress}`);
  console.log(
    `   npx hardhat verify --network ${networkName} ${fumiAddress} ${dateTimeAddress} ${norosiFontAddress}`,
  );
  console.log(
    `   npx hardhat verify --network ${networkName} ${geoNFTAddress} ${fumiAddress} ${geoMathAddress} ${geoMetadataAddress} "${chainName}" ${initialAuthorizedSigner} ${royaltyReceiver} ${royaltyBps}`,
  );
  console.log('');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('\n❌ Deployment failed:');
    console.error(error);
    process.exit(1);
  });
