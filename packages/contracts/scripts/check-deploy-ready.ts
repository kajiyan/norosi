import { ethers } from 'hardhat';
import hre from 'hardhat';
import {
  DEPLOY_GAS_TOTAL,
  RECOMMENDED_MAINNET_BALANCE_WEI,
  classifyMainnetBalance,
} from './deploy-gas';

// Chain name mapping (same as deploy.ts)
const CHAIN_NAMES: Record<string, string> = {
  amoy: 'amoy',
  polygon: 'polygon',
  sepolia: 'sepolia',
  hardhat: 'amoy',
  localhost: 'amoy',
};

async function main() {
  console.log('\n' + '='.repeat(70));
  console.log('Pre-Deployment Readiness Check');
  console.log('='.repeat(70));

  const networkName = hre.network.name;
  const chainName = CHAIN_NAMES[networkName] || networkName;

  const errors: string[] = [];
  const warnings: string[] = [];

  // hardhat.config.ts maps PRIVATE_KEY into `accounts` ONLY for
  // sepolia / polygon / amoy. `hardhat` (in-process) and `localhost`
  // use hardhat's default test mnemonic regardless of PRIVATE_KEY.
  // Match deploy.ts: treat those two as local dev and use
  // getSigners()-based deployer derivation there.
  const isLocalDevNetwork = networkName === 'hardhat' || networkName === 'localhost';

  // Issue #153: Ledger mode — LEDGER_ACCOUNT (public address) set on a real
  // network. The deployer is that address; no PRIVATE_KEY required. Resolution
  // is RPC-independent and touches no device (signing only happens at deploy).
  const ledgerAccountRaw = (process.env.LEDGER_ACCOUNT || '').trim();
  const useLedger = !isLocalDevNetwork && ledgerAccountRaw !== '';

  let deployerAddress: string;
  if (isLocalDevNetwork) {
    // Local dev: fall through to getSigners() — RPC is in-process (hardhat)
    // or a local node (`npx hardhat node`), so the RPC-independence we care
    // about on polygon doesn't apply. PRIVATE_KEY is NOT required.
    const localSigners = await ethers.getSigners();
    if (localSigners.length === 0) {
      errors.push(
        `No signer available on --network ${networkName}. Start a local node ` +
          `(\`npx hardhat node\`) or use --network hardhat.`,
      );
      console.log('\n  Network:  ', networkName);
      console.log('\nErrors:');
      errors.forEach((e) => console.log('  -', e));
      console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
      process.exit(1);
    }
    deployerAddress = await localSigners[0].getAddress();
  } else if (useLedger) {
    // Ledger mode: deployer = the public LEDGER_ACCOUNT (RPC-independent,
    // no PRIVATE_KEY, no device contact — signing only happens at deploy).
    if (!ethers.isAddress(ledgerAccountRaw)) {
      errors.push(`LEDGER_ACCOUNT is not a valid address: '${ledgerAccountRaw}'`);
      console.log('\n  Network:  ', networkName);
      console.log('\nErrors:');
      errors.forEach((e) => console.log('  -', e));
      console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
      process.exit(1);
    }
    deployerAddress = ethers.getAddress(ledgerAccountRaw); // checksummed
  } else {
    // PRIVATE_KEY-authoritative network (sepolia / amoy / polygon).
    // Issue #151 / PR #152 follow-up: derive the deployer address LOCALLY
    // from PRIVATE_KEY (pure secp256k1 math, no provider) so the
    // INITIAL_AUTHORIZED_SIGNER guard below can fail-fast with NO RPC
    // available. hardhat's `ethers.getSigners()` opens an RPC connection
    // via `provider.listAccounts()`; on a misconfigured/unreachable RPC
    // the script previously died with `ENOTFOUND` BEFORE the env-only
    // guard could fire. After this change, the negative tests are truly
    // env-only and survive a dead RPC URL.
    if (!process.env.PRIVATE_KEY) {
      errors.push('PRIVATE_KEY environment variable is not set');
      console.log('\n  Network:  ', networkName);
      console.log('\nErrors:');
      errors.forEach((e) => console.log('  -', e));
      console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
      process.exit(1);
    }
    try {
      deployerAddress = new ethers.Wallet(process.env.PRIVATE_KEY).address;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`PRIVATE_KEY is malformed (must be 0x followed by 64 hex chars): ${msg}`);
      console.log('\n  Network:  ', networkName);
      console.log('\nErrors:');
      errors.forEach((er) => console.log('  -', er));
      console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
      process.exit(1);
    }
  }

  // Issue #151: INITIAL_AUTHORIZED_SIGNER pre-flight (env-only, no RPC needed).
  // We use the static networkName (not chainId === 137) so this check works
  // without making a getNetwork() round trip.
  const isMainnetForSignerCheck = networkName === 'polygon';
  const sig = (process.env.INITIAL_AUTHORIZED_SIGNER || '').trim();

  // Polygon-only: env var must be set.
  if (isMainnetForSignerCheck && !sig) {
    errors.push(
      'INITIAL_AUTHORIZED_SIGNER must be set for polygon (mainnet) deploys. ' +
        'It must be a wallet distinct from the deployer EOA to physically separate owner from backend signer. ' +
        'See Issue #151.',
    );
  }

  // Universal: if INITIAL_AUTHORIZED_SIGNER is set on ANY network it must
  // be a valid non-zero address — otherwise `pnpm check:amoy` greenlights a
  // deploy that will fail mid-way (burning testnet POL on the 5 prerequisite
  // contracts before GeoRelationalNFT reverts InvalidAuthorizedSigner). Same
  // partial-deploy foot-gun class as the polygon path.
  if (sig) {
    if (!ethers.isAddress(sig)) {
      errors.push(`INITIAL_AUTHORIZED_SIGNER is not a valid address: '${sig}'`);
    } else if (sig === ethers.ZeroAddress) {
      errors.push('INITIAL_AUTHORIZED_SIGNER must not be the zero address');
    }
  }

  // Polygon-only: must be distinct from deployer EOA.
  if (isMainnetForSignerCheck && sig && sig.toLowerCase() === deployerAddress.toLowerCase()) {
    errors.push(
      'INITIAL_AUTHORIZED_SIGNER must NOT equal the deployer EOA. ' +
        'Same wallet = owner == signer = the security model Issue #151 is fixing.',
    );
  }

  // Issue #187: ERC-2981 royalty pre-flight (env-only, no RPC). ROYALTY_RECEIVER
  // is the royalty payout address (a treasury/Safe — may itself be a contract, so
  // no EOA check). ROYALTY_BPS defaults to 250 (2.5%).
  const royaltyReceiver = (process.env.ROYALTY_RECEIVER || '').trim();
  const royaltyBps = (process.env.ROYALTY_BPS || '250').trim();
  if (isMainnetForSignerCheck && !royaltyReceiver) {
    errors.push(
      'ROYALTY_RECEIVER must be set for polygon (mainnet) deploys (ERC-2981 royalty payout ' +
        'address, distinct from owner() and the signer). See Issue #187.',
    );
  }
  if (
    royaltyReceiver &&
    (!ethers.isAddress(royaltyReceiver) || royaltyReceiver === ethers.ZeroAddress)
  ) {
    errors.push(`ROYALTY_RECEIVER must be a valid non-zero address: '${royaltyReceiver}'`);
  }
  const royaltyBpsNum = Number(royaltyBps);
  if (!Number.isInteger(royaltyBpsNum) || royaltyBpsNum < 0 || royaltyBpsNum > 10000) {
    errors.push(`ROYALTY_BPS must be an integer 0..10000: '${royaltyBps}'`);
  }
  // Polygon-only: receiver must be distinct from the deployer EOA and the signer
  // (mirrors the deploy.ts guard). Royalties going to the soon-discarded deployer
  // key or the warm signing key is a misconfiguration. Issue #187.
  if (isMainnetForSignerCheck && royaltyReceiver) {
    if (royaltyReceiver.toLowerCase() === deployerAddress.toLowerCase()) {
      errors.push(
        'ROYALTY_RECEIVER must NOT equal the deployer EOA on polygon — set the treasury/Safe ' +
          'payout address, not the soon-discarded deployer key. See Issue #187.',
      );
    }
    if (sig && royaltyReceiver.toLowerCase() === sig.toLowerCase()) {
      errors.push(
        'ROYALTY_RECEIVER must NOT equal the backend signer (INITIAL_AUTHORIZED_SIGNER) on ' +
          'polygon — royalties must not flow to the warm signing key. See Issue #187.',
      );
    }
  }

  // Issue #188: creator-fee enforcement decision gate (env-only, no RPC). The
  // enforce/no-enforce go/no-go MUST be made explicitly at the mainnet deploy —
  // the only low-cost window (immutable contract, ~457B size headroom). See
  // CREATOR_FEE_ENFORCEMENT.md. deploy.ts mirrors this guard so a direct
  // `deploy:polygon` (which skips check:polygon) still fails fast.
  const enforcementDecision = (process.env.ENFORCEMENT_DECISION || '').trim();
  const VALID_ENFORCEMENT = ['enforce', 'no-enforce'];
  // Polygon-only: must be set.
  if (isMainnetForSignerCheck && !enforcementDecision) {
    errors.push(
      `ENFORCEMENT_DECISION must be set for polygon (mainnet) deploys (${VALID_ENFORCEMENT.join(' | ')}). ` +
        'The creator-fee enforcement go/no-go must be made explicitly at launch. See Issue #188.',
    );
  }
  // Universal: if set on ANY network it must be a valid value.
  if (enforcementDecision && !VALID_ENFORCEMENT.includes(enforcementDecision)) {
    errors.push(
      `ENFORCEMENT_DECISION must be one of ${VALID_ENFORCEMENT.join(' | ')}: '${enforcementDecision}'`,
    );
  }
  // Footgun guard: this build ships ERC-2981 signaling only — it does NOT
  // implement ERC721-C enforcement (Issue B). Block `enforce` so we never deploy
  // a contract that claims enforcement it can't perform. Relax when Issue B lands.
  if (isMainnetForSignerCheck && enforcementDecision === 'enforce') {
    errors.push(
      "ENFORCEMENT_DECISION='enforce' but this build has no on-chain enforcement (ERC721-C — see Issue B). " +
        'Land the enforcement build first, or set no-enforce. See CREATOR_FEE_ENFORCEMENT.md.',
    );
  }

  // Issue #151: early exit so RPC/balance checks don't run if signer config
  // is bad. Keeps the PR negative tests purely env-only.
  if (errors.length > 0) {
    console.log('\n  Network:  ', networkName);
    console.log('  Deployer: ', deployerAddress);
    console.log('\nErrors:');
    errors.forEach((e) => console.log('  -', e));
    console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
    process.exit(1);
  }

  // === RPC-dependent checks start here. ===
  // Bind a signer to the hardhat provider only AFTER the env-only guards pass.
  const signers = await ethers.getSigners();
  if (signers.length === 0) {
    errors.push('No signer available. Check PRIVATE_KEY configuration.');
    console.log('\n  Network:  ', networkName);
    console.log('\nErrors:');
    errors.forEach((e) => console.log('  -', e));
    console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
    process.exit(1);
  }
  // deployer is intentionally unused below — we already have deployerAddress
  // from the local derive above, and the balance / gas-price checks go through
  // ethers.provider directly.
  void signers[0];

  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const isMainnet = chainId === 137;

  const balance = await ethers.provider.getBalance(deployerAddress);

  console.log('\n  Network:  ', networkName, `(Chain ID: ${chainId})`);
  console.log('  Chain Name:', chainName);
  console.log('  Deployer: ', deployerAddress);
  console.log('  Balance:  ', ethers.formatEther(balance), 'POL');

  // Issue #151 + PR #152 codex review #4: INITIAL_AUTHORIZED_SIGNER must be
  // an EOA. The signed-mint check uses ECDSA.recover and cannot accept
  // signatures from contract wallets (Safe multisig, ERC-4337, etc.). Catch
  // the case where the env var was set to a contract address (a likely paste
  // mistake now that the runbook explicitly separates owner = Safe from
  // signer = EOA) — fails check:polygon without spending deploy gas.
  if (sig) {
    const codeAtSigner = await ethers.provider.getCode(sig);
    if (codeAtSigner !== '0x') {
      errors.push(
        `INITIAL_AUTHORIZED_SIGNER (${sig}) is a contract address, not an EOA. ` +
          `The signed-mint check uses ECDSA.recover which can only verify EOA signatures. ` +
          `Use an externally-owned account whose private key will be stored as SIGNER_PRIVATE_KEY.`,
      );
    }
  }

  // 2. Check balance.
  //   Testnet keeps a small static floor. Mainnet is handled by the gas-aware
  //   verdict in section 5 (Issue #227) — the prior static "1 POL" floor
  //   under-funded a real ~13.31M-gas deploy (the Mainnet launch cost ~4.18 POL
  //   at ~314 gwei, and 1 POL only covers ~75 gwei).
  const MIN_BALANCE_TESTNET = ethers.parseEther('0.1');

  if (balance === 0n) {
    errors.push('Deployer account has zero balance');
  } else if (!isMainnet && balance < MIN_BALANCE_TESTNET) {
    errors.push(
      `Insufficient balance: ${ethers.formatEther(balance)}, need at least ${ethers.formatEther(MIN_BALANCE_TESTNET)}`,
    );
  }

  // 3. Check RPC URL for mainnet
  if (isMainnet) {
    const rpcUrl = process.env.POLYGON_RPC_URL || '';
    if (!rpcUrl || rpcUrl === 'https://polygon-rpc.com') {
      warnings.push(
        'POLYGON_RPC_URL is using public RPC. Alchemy is recommended for mainnet reliability.',
      );
    }
  }

  // 4. Check ETHERSCAN_API_KEY
  if (!process.env.ETHERSCAN_API_KEY) {
    warnings.push(
      'ETHERSCAN_API_KEY is not set (needed for contract verification after deployment)',
    );
  }

  // 5. Gas price + Issue #227 mainnet deploy-cost projection.
  //   Resolve the conservative FEE-CAP basis (EIP-1559 maxFeePerGas first; it is
  //   an upper bound, NOT the exact effective price — the safe direction for a
  //   funding check). `feePerGas` stays null if getFeeData() throws OR returns no
  //   usable field.
  let feePerGas: bigint | null = null;
  try {
    const feeData = await ethers.provider.getFeeData();
    feePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? null;
    if (feePerGas) {
      const feeGwei = Number(feePerGas) / 1e9;
      console.log('  Fee cap:   ', feeGwei.toFixed(2), 'Gwei (maxFeePerGas/gasPrice basis)');
      if (isMainnet && feeGwei > 500) {
        warnings.push(`Fee cap unusually high: ${feeGwei.toFixed(2)} Gwei. Consider waiting.`);
      }
    }
  } catch {
    warnings.push('Could not fetch fee data (gas price unavailable)');
  }

  // Issue #227: mainnet deploy-cost vs balance. Runs OUTSIDE the try/catch so a
  // getFeeData() exception (feePerGas === null) still routes through the
  // cannot-project hard floor rather than leaving the balance unguarded.
  if (isMainnet && balance > 0n) {
    const verdict = classifyMainnetBalance(balance, feePerGas);
    const balPol = ethers.formatEther(balance);
    const projPol = verdict.projectedWei !== null ? ethers.formatEther(verdict.projectedWei) : null;
    const feeGwei = feePerGas !== null ? (Number(feePerGas) / 1e9).toFixed(2) : null;
    const guidePol = ethers.formatEther(RECOMMENDED_MAINNET_BALANCE_WEI);

    if (verdict.reasons.includes('below-projected')) {
      errors.push(
        `Insufficient balance for the 6-contract deploy: have ${balPol} POL; ` +
          `~${DEPLOY_GAS_TOTAL.toString()} gas × ${feeGwei} gwei fee cap ≈ ${projPol} POL ` +
          `(upper-bound projection). Fund more or wait for lower gas. See DEPLOYMENT.md §1.1.`,
      );
    } else if (verdict.reasons.includes('cannot-project')) {
      if (verdict.level === 'error') {
        errors.push(
          `Cannot project deploy cost (fee/gas price unavailable) and balance ${balPol} POL is below ` +
            `the ${guidePol} POL guideline. Fund ≥ ${guidePol} POL or retry with a working RPC. ` +
            `See DEPLOYMENT.md §1.1.`,
        );
      } else {
        warnings.push(
          `Could not project deploy cost (fee/gas price unavailable); proceeding on the ${guidePol} POL ` +
            `guideline (balance ${balPol} POL). See DEPLOYMENT.md §1.1.`,
        );
      }
    } else {
      if (verdict.reasons.includes('thin-margin')) {
        const recommend =
          projPol !== null ? `${(Number(projPol) * 1.5).toFixed(4)} POL` : '1.5× the projection';
        warnings.push(
          `Thin balance margin for the deploy: have ${balPol} POL vs ~${projPol} POL projected at ` +
            `${feeGwei} gwei fee cap. Gas can rise across the 6 sequential txs — recommend ≥ ${recommend}. ` +
            `See DEPLOYMENT.md §1.1.`,
        );
      }
      if (verdict.reasons.includes('below-guideline')) {
        warnings.push(
          `Balance ${balPol} POL is below the ${guidePol} POL funding guideline (spike buffer for the ` +
            `6-tx deploy). See DEPLOYMENT.md §1.1.`,
        );
      }
    }
  }

  // 6. Mainnet safety warning
  if (isMainnet) {
    console.log('\n  *** WARNING: This is POLYGON MAINNET. Real funds will be spent. ***');
  }

  // Report
  if (warnings.length > 0) {
    console.log('\nWarnings:');
    warnings.forEach((w) => console.log('  -', w));
  }

  if (errors.length > 0) {
    console.log('\nErrors:');
    errors.forEach((e) => console.log('  -', e));
    console.log('\n  CHECKS FAILED. Fix errors before deploying.\n');
    process.exit(1);
  } else {
    console.log('\n  All checks passed. Ready to deploy.');
    console.log(`  Run: pnpm deploy:${networkName}\n`);
  }
}

main().catch((error) => {
  console.error('\nCheck failed:', error.message || error);
  process.exit(1);
});
