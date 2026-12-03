import { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';
import { calculateH3 } from '../test/helpers/h3Helper';

// On-chain PoC for issue #58 reentrancy hardening.
//
// Deploys MaliciousReceiver to Amoy, mints a parent token to the deployer,
// then drives signedMintWithChain so that the receiver = MaliciousContract,
// which re-enters setNodeReferring during onERC721Received. The attack is
// expected to be rejected by the nonReentrant guard; the receiver swallows
// the revert with try/catch so the outer mint still succeeds. We then
// inspect the on-chain state to confirm no invariants were corrupted.
//
// NOTE (Issue #151): signedMintWithChain now verifies `authorizedSigner`
// instead of `owner()`. The signer wallet used here (= deployer) must equal
// the contract's authorizedSigner for the PoC to execute. If re-running on
// a contract where owner != authorizedSigner, prepend a
// `grn.setAuthorizedSigner(signerAddr)` call after the L30-L34 sanity check.
// A clean rewrite of this PoC against the new architecture is tracked as a
// separate follow-up.

async function main() {
  const deploymentPath = path.join(__dirname, '..', 'deployments', 'deployment-amoy-latest.json');
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, 'utf-8'));
  const addr: string = deployment.contracts.GeoRelationalNFT;

  console.log(`\nIssue #58 verification on ${deployment.network} (chainId ${deployment.chainId})`);
  console.log(`  GeoRelationalNFT: ${addr}`);
  console.log(`  Fumi:             ${deployment.contracts.Fumi}\n`);

  const [signer] = await ethers.getSigners();
  const signerAddr = await signer.getAddress();
  console.log(`  Signer (owner / sponsor): ${signerAddr}\n`);

  const grn = await ethers.getContractAt('GeoRelationalNFT', addr, signer);

  // Sanity: ensure we are the contract owner (signedMintWithChain validates this)
  const onChainOwner: string = await grn.owner();
  if (onChainOwner.toLowerCase() !== signerAddr.toLowerCase()) {
    throw new Error(`Signer is not contract owner. Owner: ${onChainOwner}`);
  }

  // 1) Deploy MaliciousReceiver fresh on Amoy
  console.log('=== Deploying MaliciousReceiver ===');
  const ReceiverFactory = await ethers.getContractFactory('MaliciousReceiver');
  const receiver = await ReceiverFactory.deploy();
  await receiver.waitForDeployment();
  const receiverAddr = await receiver.getAddress();
  console.log(`  MaliciousReceiver: ${receiverAddr}\n`);

  // 2) Mint a parent token (owner mint, no chain)
  console.log('=== Minting parent token (owner mint) ===');
  const parentLat = 35_658_584n; // Tokyo
  const parentLon = 139_745_438n;
  const parentH3 = calculateH3(Number(parentLat) / 1e6, Number(parentLon) / 1e6);

  const parentTx = await grn.mint(parentLat, parentLon, 5n, 0n, 'Issue #58 parent', parentH3);
  const parentRcpt = await parentTx.wait();
  const parentEv = parentRcpt!.logs.find((l: any) => {
    try {
      return grn.interface.parseLog(l)?.name === 'FumiMinted';
    } catch {
      return false;
    }
  });
  const parentId: bigint = grn.interface.parseLog(parentEv!)!.args.tokenId;
  console.log(`  parent tokenId: ${parentId.toString()}`);
  console.log(`  parent tx: ${parentTx.hash}\n`);

  const refCountBefore = await grn.refCountOf(parentId);
  const uniqueBefore = await grn.uniqueRefCountOf(parentId);

  // 3) signedMintWithChain to MaliciousReceiver (RemoveInitial attack)
  console.log('=== signedMintWithChain to MaliciousReceiver (RemoveInitial attack) ===');

  // Configure receiver to attempt setNodeReferring(child, [self], [[parent]])
  // during onERC721Received. Note: any non-initial tokenId would attempt to
  // drop the real parent. For PoC we pass [parentId] itself so the attack is
  // structurally meaningful (a guard rejection is the same).
  await (await receiver.configure(1 /* RemoveInitial */, addr, [parentId])).wait();

  const childLat = 34_693_738n; // Osaka
  const childLon = 135_502_165n;
  const childH3 = calculateH3(Number(childLat) / 1e6, Number(childLon) / 1e6);

  // EIP-712 domain & type (Issue #57: domain version bumped to "3" and
  // typed data includes `deadline`).
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const domain = {
    name: 'NOROSI',
    version: '3',
    chainId,
    verifyingContract: addr,
  };
  const MintWithChainType = {
    MintWithChain: [
      { name: 'to', type: 'address' },
      { name: 'refAddresses', type: 'address[]' },
      { name: 'refTokenIds', type: 'uint256[]' },
      { name: 'latitude', type: 'int256' },
      { name: 'longitude', type: 'int256' },
      { name: 'elevation', type: 'int256' },
      { name: 'colorIndex', type: 'uint256' },
      { name: 'message', type: 'string' },
      { name: 'h3r6', type: 'string' },
      { name: 'h3r8', type: 'string' },
      { name: 'h3r10', type: 'string' },
      { name: 'h3r12', type: 'string' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  };

  const nonce = await grn.nonces(receiverAddr);
  // Issue #57: 1-hour deadline gives plenty of slack for the verification
  // script's manual reproduction flow without weakening the security premise.
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const value = {
    to: receiverAddr,
    refAddresses: [addr],
    refTokenIds: [parentId],
    latitude: childLat,
    longitude: childLon,
    elevation: 5n,
    colorIndex: 0n,
    message: 'Issue #58 child',
    h3r6: childH3.h3r6,
    h3r8: childH3.h3r8,
    h3r10: childH3.h3r10,
    h3r12: childH3.h3r12,
    nonce,
    deadline,
  };
  const signature = await signer.signTypedData(domain, MintWithChainType, value);

  const childTx = await grn.signedMintWithChain(
    value.to,
    value.refAddresses,
    value.refTokenIds,
    value.latitude,
    value.longitude,
    value.elevation,
    value.colorIndex,
    value.message,
    { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
    value.deadline,
    signature,
  );
  const childRcpt = await childTx.wait();
  const childEv = childRcpt!.logs.find((l: any) => {
    try {
      return grn.interface.parseLog(l)?.name === 'FumiMinted';
    } catch {
      return false;
    }
  });
  const childId: bigint = grn.interface.parseLog(childEv!)!.args.tokenId;
  console.log(`  child tokenId: ${childId.toString()}`);
  console.log(`  child tx: ${childTx.hash}\n`);

  // 4) Inspect on-chain state
  console.log('=== Post-mint state inspection ===');
  const callAttempted: boolean = await receiver.callAttempted();
  const callReverted: boolean = await receiver.callReverted();
  console.log(`  receiver.callAttempted: ${callAttempted}`);
  console.log(`  receiver.callReverted:  ${callReverted}`);

  const [refAddrs, refIds] = await grn.referringOf(addr, childId);
  console.log(`  referringOf(child).addresses: ${refAddrs}`);
  console.log(
    `  referringOf(child).tokenIds:  ${refIds.map((arr: bigint[]) => arr.map((b) => b.toString()))}`,
  );

  const refCountAfter = await grn.refCountOf(parentId);
  const uniqueAfter = await grn.uniqueRefCountOf(parentId);
  console.log(`  refCount[parent]:       ${refCountBefore} -> ${refCountAfter}`);
  console.log(`  uniqueRefCount[parent]: ${uniqueBefore} -> ${uniqueAfter}\n`);

  // 5) Assertions
  const asserts: Record<string, boolean> = {
    'attack was attempted in callback': callAttempted,
    'attack was rejected by nonReentrant': callReverted,
    'initial reference still points to parent':
      refAddrs.length === 1 &&
      refAddrs[0].toLowerCase() === addr.toLowerCase() &&
      refIds[0].length === 1 &&
      refIds[0][0] === parentId,
    'refCount advanced by exactly 1': refCountAfter === refCountBefore + 1n,
    'uniqueRefCount advanced by exactly 1': uniqueAfter === uniqueBefore + 1n,
  };

  for (const [k, v] of Object.entries(asserts)) {
    console.log(`  ${v ? '✓' : '✗'} ${k}`);
  }

  const summary = {
    timestamp: new Date().toISOString(),
    network: deployment.network,
    chainId: Number(chainId),
    contracts: {
      GeoRelationalNFT: addr,
      Fumi: deployment.contracts.Fumi,
      MaliciousReceiver: receiverAddr,
    },
    transactions: {
      parentMint: { tokenId: parentId.toString(), hash: parentTx.hash },
      attackedChildMint: { tokenId: childId.toString(), hash: childTx.hash },
    },
    state: {
      callAttempted,
      callReverted,
      initialReferenceProtected:
        refAddrs.length === 1 &&
        refAddrs[0].toLowerCase() === addr.toLowerCase() &&
        refIds[0][0] === parentId,
      refCountBefore: refCountBefore.toString(),
      refCountAfter: refCountAfter.toString(),
      uniqueBefore: uniqueBefore.toString(),
      uniqueAfter: uniqueAfter.toString(),
    },
    asserts,
  };

  const summaryPath = path.join(__dirname, '..', 'svg-samples', 'issue-58-summary.json');
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  console.log(`\nSummary: ${summaryPath}`);

  const allPass = Object.values(asserts).every(Boolean);
  console.log(`\nOverall: ${allPass ? 'PASS ✓' : 'FAIL ✗'}`);
  if (!allPass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
