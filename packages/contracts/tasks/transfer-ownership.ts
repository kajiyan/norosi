import { task } from 'hardhat/config';
import * as fs from 'fs';
import * as path from 'path';
// NOTE: this file is imported BY hardhat.config.ts, so it must NOT do a
// top-level `import hre from 'hardhat'` (hre is not ready during config load).
// Use the `hre` passed to setAction instead.

/**
 * Issue #153 Phase 1 P2 — guarded two-step Ownable2Step ownership handoff to a
 * Safe multisig. Dry-run by default; `--execute` performs the EOA-side
 * `transferOwnership`; `--verify` confirms the post-`acceptOwnership` end state.
 * The Safe-side `acceptOwnership()` is intentionally NOT automated — the Safe
 * runs it via its Transaction Builder.
 */

type Mode = 'status' | 'dry-run' | 'execute' | 'verify';

export interface TransferOwnershipResult {
  network: string;
  chainId: number;
  contract: string;
  owner: string;
  pendingOwner: string;
  mode: Mode;
  newOwner?: string;
  isContract?: boolean;
  pendingOwnerAfter?: string;
  warnings: string[];
}

/**
 * Whether a non-contract (EOA) ownership target is a HARD failure (vs a warning).
 * A Mainnet contract's owner must be a Safe multisig (a contract), so:
 *  - verify   → enforced on polygon (confirming the handoff landed on the Safe);
 *  - transfer → enforced on polygon only when actually `--execute`-ing;
 *  - dry-run / hardhat / localhost → warning only (rehearsals / tests use EOAs).
 * Pure (no RPC) so the polygon branch is unit-testable without a live chain.
 */
export function enforceContractOwner(
  networkName: string,
  opts: { verify: boolean; execute: boolean },
): boolean {
  if (opts.verify) return networkName === 'polygon';
  return networkName === 'polygon' && opts.execute;
}

/**
 * Assert the live chain is Polygon Mainnet (137) whenever `--network polygon` is
 * selected — for EVERY mode, not just `--execute`. Reading owner()/getCode off a
 * wrong-chain RPC would let the confirmation tool report a handoff complete (or
 * fail a real one) against the wrong chain. Pure (no RPC) for unit testing.
 */
export function assertPolygonChainId(networkName: string, chainId: number): void {
  if (networkName === 'polygon' && chainId !== 137) {
    throw new Error(
      `[NOROSI] network polygon but the RPC chainId is ${chainId}, expected 137. ` +
        `Check POLYGON_RPC_URL — it is pointed at the wrong chain.`,
    );
  }
}

task('transfer-ownership', 'Two-step Ownable2Step ownership handoff to a Safe (Issue #153)')
  .addOptionalParam('newOwner', 'New owner (Safe) address')
  .addOptionalParam('contract', 'GeoRelationalNFT address (default: deployment manifest)')
  .addFlag('execute', 'Send transferOwnership for real (default: dry-run)')
  .addFlag('verify', 'Read-only post-accept check: owner == new-owner && pendingOwner == 0')
  .setAction(async (args, hre): Promise<TransferOwnershipResult> => {
    const { ethers } = hre;
    const networkName = hre.network.name;
    const isLocalDevNetwork = networkName === 'hardhat' || networkName === 'localhost';
    const warnings: string[] = [];

    const newOwnerRaw = (args.newOwner ?? '').trim();
    const verify: boolean = args.verify === true;
    // verify takes precedence over execute: a read-only verify must work on any
    // network, so under --verify the --execute guards/path never fire.
    const execute: boolean = args.execute === true && !verify;

    // --- 1. Resolve the GeoRelationalNFT address (--contract or manifest) ---
    let contractAddress: string;
    if (args.contract && String(args.contract).trim() !== '') {
      const raw = String(args.contract).trim();
      if (!ethers.isAddress(raw)) {
        throw new Error(`[NOROSI] --contract is not a valid address: '${raw}'`);
      }
      contractAddress = ethers.getAddress(raw);
    } else {
      const manifestPath = path.join(
        __dirname,
        '..',
        'deployments',
        `deployment-${networkName}-latest.json`,
      );
      if (!fs.existsSync(manifestPath)) {
        throw new Error(
          `[NOROSI] No deployment manifest at ${manifestPath} and no --contract given. ` +
            `Pass --contract 0x<GeoRelationalNFT>.`,
        );
      }
      let manifest: { contracts?: { GeoRelationalNFT?: string } };
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      } catch (e) {
        throw new Error(
          `[NOROSI] Deployment manifest ${manifestPath} is not valid JSON: ` +
            `${(e as Error).message}. Pass --contract 0x<GeoRelationalNFT> instead.`,
        );
      }
      const fromManifest = manifest?.contracts?.GeoRelationalNFT;
      if (!fromManifest || !ethers.isAddress(fromManifest)) {
        throw new Error(
          `[NOROSI] Deployment manifest ${manifestPath} has no valid ` +
            `contracts.GeoRelationalNFT address (got: '${fromManifest}').`,
        );
      }
      contractAddress = ethers.getAddress(fromManifest);
    }

    // --- 2. Early --execute network guard (RPC-free) ---
    // The destructive --execute is only allowed on the real Mainnet target
    // (polygon) or a local dev network for tests.
    if (execute && networkName !== 'polygon' && !isLocalDevNetwork) {
      throw new Error(
        `[NOROSI] --execute is only allowed on --network polygon ` +
          `(or hardhat/localhost for testing). Got: '${networkName}'. ` +
          `Use --new-owner without --execute for a dry-run on any network.`,
      );
    }

    // --- 3. Read state — but FIRST assert the live chain for every mode ---
    const grn = await ethers.getContractAt('GeoRelationalNFT', contractAddress);
    const chainId = Number((await ethers.provider.getNetwork()).chainId);
    // Never trust owner()/getCode reads on a wrong-chain RPC (status, dry-run,
    // verify and execute all rely on them). A clean [NOROSI] beats a confusing
    // contract-call error from the wrong chain.
    assertPolygonChainId(networkName, chainId);
    const currentOwner: string = await grn.owner();
    const currentPending: string = await grn.pendingOwner();

    console.log('\n' + '='.repeat(70));
    console.log('🔑 OWNERSHIP TRANSFER (Ownable2Step, Issue #153)');
    console.log('='.repeat(70));
    console.log('   Network:       ', networkName, `(chainId ${chainId})`);
    console.log('   Contract:      ', contractAddress);
    console.log('   owner():       ', currentOwner);
    console.log('   pendingOwner():', currentPending);

    const base = {
      network: networkName,
      chainId,
      contract: contractAddress,
      owner: currentOwner,
      pendingOwner: currentPending,
      warnings,
    };

    // Shared Safe-is-a-contract check: the handoff target should be a Safe
    // multisig (a contract). `enforce` (computed per call site via
    // enforceContractOwner) makes a non-contract a hard failure; otherwise it
    // is a warning so tests / rehearsals can hand off to an EOA.
    const assertSafeIsContract = async (target: string, enforce: boolean): Promise<boolean> => {
      const isContract = (await ethers.provider.getCode(target)) !== '0x';
      if (!isContract) {
        if (enforce) {
          throw new Error(
            `[NOROSI] refusing to treat a non-contract (EOA) address as the Safe owner: ${target}. ` +
              `Mainnet ownership must go to a Safe multisig contract.`,
          );
        }
        warnings.push(
          `target ${target} is an EOA, not a contract — Mainnet ownership should go to a Safe multisig`,
        );
      }
      return isContract;
    };

    const requireNewOwner = (): string => {
      if (!newOwnerRaw) {
        throw new Error('[NOROSI] --new-owner is required for this mode.');
      }
      if (!ethers.isAddress(newOwnerRaw) || newOwnerRaw === ethers.ZeroAddress) {
        throw new Error(
          `[NOROSI] --new-owner must be a valid non-zero address. Got: '${newOwnerRaw}'.`,
        );
      }
      return ethers.getAddress(newOwnerRaw);
    };

    // --- 4. --verify (read-only, takes precedence over --execute) ---
    if (verify) {
      const expected = requireNewOwner();
      // On polygon a non-contract owner is a hard FAIL — verify exists to
      // confirm ownership landed on a Safe, so an EOA can't report "complete".
      const isContract = await assertSafeIsContract(
        expected,
        enforceContractOwner(networkName, { verify: true, execute }),
      );
      const ownerOk = currentOwner.toLowerCase() === expected.toLowerCase();
      const pendingOk = currentPending === ethers.ZeroAddress;
      console.log('\n   Verifying post-accept end state:');
      console.log(`   owner() == ${expected}         : ${ownerOk ? 'PASS' : 'FAIL'}`);
      console.log(`   pendingOwner() == 0x0          : ${pendingOk ? 'PASS' : 'FAIL'}`);
      if (!ownerOk || !pendingOk) {
        throw new Error(
          `[NOROSI] verify FAILED: owner=${currentOwner} (want ${expected}), ` +
            `pendingOwner=${currentPending} (want zero). The handoff is NOT complete.`,
        );
      }
      console.log('\n   ✅ Handoff complete — owner is the Safe and no transfer is pending.');
      if (warnings.length > 0) console.log('   ⚠️  Warnings:', warnings.join('; '));
      console.log('');
      return { ...base, mode: 'verify', newOwner: expected, isContract };
    }

    // --- 5. Status mode (no --new-owner): state already displayed ---
    if (!newOwnerRaw) {
      console.log('\n   (status only — pass --new-owner 0x<safe> to dry-run a transfer)\n');
      return { ...base, mode: 'status' };
    }

    // --- 6. Transfer (dry-run default / --execute) ---
    const newOwner = requireNewOwner();
    if (newOwner.toLowerCase() === currentOwner.toLowerCase()) {
      warnings.push(`--new-owner ${newOwner} is already the current owner — transfer is a no-op`);
    }
    if (
      currentPending !== ethers.ZeroAddress &&
      currentPending.toLowerCase() !== newOwner.toLowerCase()
    ) {
      warnings.push(
        `a different pending transfer to ${currentPending} is in progress — this overwrites it`,
      );
    }
    // On polygon, only --execute hard-fails an EOA target; dry-run warns so a
    // not-yet-deployed Safe can still be previewed.
    const isContract = await assertSafeIsContract(
      newOwner,
      enforceContractOwner(networkName, { verify: false, execute }),
    );

    // Signer must be the current owner (both dry-run and execute).
    const signers = await ethers.getSigners();
    if (signers.length === 0) {
      throw new Error('[NOROSI] no signer available; set PRIVATE_KEY or LEDGER_ACCOUNT.');
    }
    const signer = signers[0];
    const signerAddress = await signer.getAddress();
    if (signerAddress.toLowerCase() !== currentOwner.toLowerCase()) {
      throw new Error(
        `[NOROSI] connected signer ${signerAddress} is not the current owner ${currentOwner}; ` +
          `transferOwnership would revert. In Ledger mode ensure LEDGER_ACCOUNT == owner().`,
      );
    }

    if (warnings.length > 0) console.log('\n   ⚠️  Warnings:', warnings.join('; '));

    if (!execute) {
      console.log(`\n   DRY RUN — no state changed. Would set pendingOwner = ${newOwner}.`);
      console.log('   Re-run with --execute to perform the transfer.\n');
      return { ...base, mode: 'dry-run', newOwner, isContract };
    }

    // --execute (destructive; network/chainId already asserted in step 2).
    console.log(`\n   Sending transferOwnership(${newOwner}) from ${signerAddress} …`);
    const tx = await grn.connect(signer).transferOwnership(newOwner);
    console.log('   tx:', tx.hash);
    await tx.wait();
    const pendingOwnerAfter: string = await grn.pendingOwner();
    if (pendingOwnerAfter.toLowerCase() !== newOwner.toLowerCase()) {
      throw new Error(
        `[NOROSI] post-transfer assert FAILED: pendingOwner is ${pendingOwnerAfter}, ` +
          `expected ${newOwner}.`,
      );
    }
    console.log(`\n   ✅ transferOwnership complete. pendingOwner = ${pendingOwnerAfter}.`);
    console.log('   Next steps:');
    console.log(
      `   1. The Safe (${newOwner}) must call acceptOwnership() via its Transaction Builder`,
    );
    console.log('      (this tool does NOT do it).');
    console.log(
      `   2. Then run: pnpm transfer-ownership:${networkName} --new-owner ${newOwner} --verify\n`,
    );
    return { ...base, mode: 'execute', newOwner, isContract, pendingOwnerAfter };
  });
