import { expect } from 'chai';
import hre, { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';
import { SignerWithAddress } from '@nomicfoundation/hardhat-ethers/signers';
import type { GeoRelationalNFT } from '../typechain-types';
import type { TransferOwnershipResult } from '../tasks/transfer-ownership';
import { enforceContractOwner, assertPolygonChainId } from '../tasks/transfer-ownership';

/** Run the task and get its structured result (typed). */
async function runTask(args: Record<string, unknown>): Promise<TransferOwnershipResult> {
  return (await hre.run('transfer-ownership', args)) as TransferOwnershipResult;
}

/** This repo has no registered chai-as-promised; assert [NOROSI] throws via try/catch. */
async function expectNorosiThrow(p: Promise<unknown>): Promise<void> {
  let err: Error | undefined;
  try {
    await p;
  } catch (e) {
    err = e as Error;
  }
  expect(err, 'expected a thrown error').to.be.instanceOf(Error);
  expect(err!.message).to.include('[NOROSI]');
}

describe('transfer-ownership task (Issue #153)', function () {
  let owner: SignerWithAddress;
  let addr1: SignerWithAddress;
  let addr2: SignerWithAddress;
  let grn: GeoRelationalNFT;
  let grnAddress: string;

  beforeEach(async function () {
    [owner, addr1, addr2] = await ethers.getSigners();

    const DateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    await DateTime.waitForDeployment();
    const GeoMath = await (await ethers.getContractFactory('GeoMath')).deploy();
    await GeoMath.waitForDeployment();
    const GeoMetadata = await (await ethers.getContractFactory('GeoMetadata')).deploy();
    await GeoMetadata.waitForDeployment();
    const NOROSIFont = await (await ethers.getContractFactory('NOROSIFont')).deploy();
    await NOROSIFont.waitForDeployment();
    const Fumi = await (
      await ethers.getContractFactory('Fumi')
    ).deploy(await DateTime.getAddress(), await NOROSIFont.getAddress());
    await Fumi.waitForDeployment();

    grn = (await (
      await ethers.getContractFactory('GeoRelationalNFT')
    ).deploy(
      await Fumi.getAddress(),
      await GeoMath.getAddress(),
      await GeoMetadata.getAddress(),
      'amoy',
      owner.address, // default authorizedSigner = owner (backward-compat)
      owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
      250, // Issue #187: 2.5%
    )) as unknown as GeoRelationalNFT;
    await grn.waitForDeployment();
    grnAddress = await grn.getAddress();
  });

  it('status mode (no --new-owner): displays state, no change', async function () {
    const result = await runTask({ contract: grnAddress });
    expect(result.mode).to.equal('status');
    expect(await grn.pendingOwner()).to.equal(ethers.ZeroAddress);
  });

  it('dry-run (default): no state change, EOA-target warning', async function () {
    const result = await runTask({ contract: grnAddress, newOwner: addr1.address });
    expect(result.mode).to.equal('dry-run');
    expect(await grn.pendingOwner()).to.equal(ethers.ZeroAddress);
    expect(result.warnings.some((w) => w.includes('is an EOA'))).to.equal(true);
  });

  it('--execute: sets pendingOwner, owner unchanged', async function () {
    const result = await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true });
    expect(result.mode).to.equal('execute');
    expect(result.pendingOwnerAfter).to.equal(addr1.address);
    expect(await grn.pendingOwner()).to.equal(addr1.address);
    expect(await grn.owner()).to.equal(owner.address);
  });

  it('full round-trip: execute -> Safe acceptOwnership -> --verify passes', async function () {
    await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true });
    // Simulate the Safe accepting (addr1 stands in for the Safe).
    await grn.connect(addr1).acceptOwnership();
    expect(await grn.owner()).to.equal(addr1.address);

    const result = await runTask({ contract: grnAddress, newOwner: addr1.address, verify: true });
    expect(result.mode).to.equal('verify');
    expect(await grn.owner()).to.equal(addr1.address);
    expect(await grn.pendingOwner()).to.equal(ethers.ZeroAddress);
  });

  it('rejects a zero / invalid --new-owner', async function () {
    await expectNorosiThrow(runTask({ contract: grnAddress, newOwner: ethers.ZeroAddress }));
    await expectNorosiThrow(runTask({ contract: grnAddress, newOwner: 'not-an-address' }));
  });

  it('--verify before acceptOwnership fails (owner still original)', async function () {
    await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true });
    await expectNorosiThrow(
      runTask({ contract: grnAddress, newOwner: addr1.address, verify: true }),
    );
  });

  it('rejects when the connected signer is not the current owner', async function () {
    // Move ownership to addr1; now getSigners()[0] (owner) is no longer the owner.
    await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true });
    await grn.connect(addr1).acceptOwnership();
    await expectNorosiThrow(
      runTask({ contract: grnAddress, newOwner: addr2.address, execute: true }),
    );
  });

  it('rejects an invalid --contract address', async function () {
    await expectNorosiThrow(runTask({ contract: 'nope', newOwner: addr1.address }));
  });

  it('warns when --new-owner is already the current owner (dry-run no-op)', async function () {
    const result = await runTask({ contract: grnAddress, newOwner: owner.address });
    expect(result.warnings.some((w) => w.includes('already the current owner'))).to.equal(true);
  });

  it('warns when a different pending transfer is overwritten', async function () {
    await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true }); // pending = addr1
    const result = await runTask({ contract: grnAddress, newOwner: addr2.address }); // dry-run to addr2
    expect(result.warnings.some((w) => w.includes('overwrites it'))).to.equal(true);
  });

  it('--verify takes precedence over --execute (no execute-only guard fires)', async function () {
    await runTask({ contract: grnAddress, newOwner: addr1.address, execute: true });
    await grn.connect(addr1).acceptOwnership();
    // verify + execute together → read-only verify path, not the destructive one.
    const result = await runTask({
      contract: grnAddress,
      newOwner: addr1.address,
      verify: true,
      execute: true,
    });
    expect(result.mode).to.equal('verify');
  });

  describe('manifest fallback (no --contract)', function () {
    // deployment-hardhat-latest.json is gitignored/untracked, so it may not
    // exist on CI. Record existence, back up if present, and always restore /
    // unlink in a finally so the working tree is never left dirty.
    const manifestPath = path.join(
      __dirname,
      '..',
      'deployments',
      'deployment-hardhat-latest.json',
    );

    async function withManifest(contents: unknown, fn: () => Promise<void>): Promise<void> {
      const had = fs.existsSync(manifestPath);
      const backup = had ? fs.readFileSync(manifestPath) : null;
      try {
        fs.writeFileSync(manifestPath, JSON.stringify(contents, null, 2));
        await fn();
      } finally {
        if (had && backup) fs.writeFileSync(manifestPath, backup);
        else if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
      }
    }

    it('resolves GeoRelationalNFT from the manifest', async function () {
      await withManifest({ contracts: { GeoRelationalNFT: grnAddress } }, async () => {
        const result = await runTask({ newOwner: addr1.address });
        expect(result.contract).to.equal(grnAddress);
      });
    });

    it('rejects a manifest with an invalid GeoRelationalNFT address', async function () {
      await withManifest({ contracts: { GeoRelationalNFT: '0xdead' } }, async () => {
        await expectNorosiThrow(runTask({ newOwner: addr1.address }));
      });
    });

    it('rejects a corrupt (non-JSON) manifest with a [NOROSI] message', async function () {
      const had = fs.existsSync(manifestPath);
      const backup = had ? fs.readFileSync(manifestPath) : null;
      try {
        fs.writeFileSync(manifestPath, '{ not json'); // raw corrupt bytes
        await expectNorosiThrow(runTask({ newOwner: addr1.address }));
      } finally {
        if (had && backup) fs.writeFileSync(manifestPath, backup);
        else if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
      }
    });
  });

  // Pure guard predicates — exercise the polygon branches that a hardhat unit
  // test can't reach via a live RPC.
  describe('guard predicates (pure)', function () {
    it('enforceContractOwner: polygon verify/execute enforce; dry-run + local warn', function () {
      expect(enforceContractOwner('polygon', { verify: true, execute: false })).to.equal(true);
      expect(enforceContractOwner('polygon', { verify: false, execute: true })).to.equal(true);
      expect(enforceContractOwner('polygon', { verify: false, execute: false })).to.equal(false); // dry-run
      expect(enforceContractOwner('hardhat', { verify: true, execute: true })).to.equal(false);
      expect(enforceContractOwner('localhost', { verify: false, execute: true })).to.equal(false);
      expect(enforceContractOwner('amoy', { verify: true, execute: false })).to.equal(false);
    });

    it('assertPolygonChainId: throws [NOROSI] on polygon when chainId != 137, else no-op', function () {
      let err: Error | undefined;
      try {
        assertPolygonChainId('polygon', 80002);
      } catch (e) {
        err = e as Error;
      }
      expect(err).to.be.instanceOf(Error);
      expect(err!.message).to.include('[NOROSI]');
      // No-op cases must not throw:
      expect(() => assertPolygonChainId('polygon', 137)).to.not.throw();
      expect(() => assertPolygonChainId('hardhat', 31337)).to.not.throw();
      expect(() => assertPolygonChainId('amoy', 80002)).to.not.throw();
    });
  });
});
