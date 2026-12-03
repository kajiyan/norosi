/**
 * One owner-only call on a GeoRelationalNFT — pause / unpause / setAuthorizedSigner — signed by
 * the contract's owner account on the selected network: the Ledger on polygon (LEDGER_ACCOUNT in
 * .env.polygon; enable "Blind signing" on the device). Used for the cutover steps in
 * packages/infra/ROLLBACK.md §3.9 (pause the old contract, rotate the new contract's signer).
 *
 * Dry run by default: the call is simulated from the owner (eth_call + gas estimate), which
 * proves the owner, the arguments and the contract state without the device. Sends only with
 * OWNER_CALL_SEND=1.
 *
 *   OWNER_CALL=pause CONTRACT=<old> pnpm exec hardhat run scripts/owner-call.ts --network polygon
 *   OWNER_CALL=setAuthorizedSigner CONTRACT=<new> SIGNER=<warm key address> pnpm exec hardhat run …
 *   OWNER_CALL_SEND=1 OWNER_CALL=… CONTRACT=… pnpm exec hardhat run …   # send
 */
import hre, { ethers } from 'hardhat';

const CALLS = ['pause', 'unpause', 'setAuthorizedSigner'];

async function main() {
  const call = (process.env.OWNER_CALL ?? '').trim();
  if (!CALLS.includes(call)) throw new Error(`OWNER_CALL must be one of: ${CALLS.join(', ')}`);
  const address = ethers.getAddress((process.env.CONTRACT ?? '').trim());
  const args =
    call === 'setAuthorizedSigner' ? [ethers.getAddress((process.env.SIGNER ?? '').trim())] : [];
  const send = process.env.OWNER_CALL_SEND === '1';

  const { chainId } = await ethers.provider.getNetwork();
  if (hre.network.name === 'polygon' && chainId !== 137n) {
    throw new Error(`network polygon but the RPC chainId is ${chainId}, expected 137`);
  }

  const nft = await ethers.getContractAt('GeoRelationalNFT', address);
  const owner = await nft.owner();
  const state = async () =>
    `paused ${await nft.paused()} | authorizedSigner ${await nft.authorizedSigner()} | ` +
    `totalSupply ${await nft.totalSupply()}`;
  console.log(`\n${hre.network.name} (chainId ${chainId}) ${address}`);
  console.log(`  owner    ${owner}`);
  console.log(`  before   ${await state()}`);
  console.log(`  call     ${call}(${args.join(', ')})${send ? '' : '  [dry run]'}`);

  // getSigner(owner): on polygon the Ledger plugin signs for LEDGER_ACCOUNT; any other address
  // is passed to the RPC, which refuses to send for it.
  const fn = nft.connect(await ethers.getSigner(owner)).getFunction(call);
  await fn.staticCall(...args); // reverts here, with the contract's reason, if it would on-chain
  const gas = await fn.estimateGas(...args);
  console.log(`  simulated from the owner: ok, gas ≈ ${gas}`);
  if (!send) {
    console.log('  not sent (OWNER_CALL_SEND=1 sends it)\n');
    return;
  }

  console.log('  confirm on the Ledger…');
  const tx = await fn(...args);
  console.log(`  sent     ${tx.hash}`);
  const receipt = await tx.wait();
  console.log(
    `  mined    block ${receipt?.blockNumber} | status ${receipt?.status} | gasUsed ${receipt?.gasUsed}`,
  );
  console.log(`  after    ${await state()}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
