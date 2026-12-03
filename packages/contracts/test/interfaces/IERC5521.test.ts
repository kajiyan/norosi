import { expect } from 'chai';
import { ethers, artifacts } from 'hardhat';

/**
 * contracts/interfaces/IERC5521.sol must stay identical to the ERC-5521 specification's
 * `IERC_5521` — its ERC-165 id is what GeoRelationalNFT advertises.
 */
describe('IERC5521 Interface', () => {
  const SPEC_FUNCTIONS = [
    'setNode(uint256,address[],uint256[][])',
    'referringOf(address,uint256)',
    'referredOf(address,uint256)',
    'createdTimestampOf(address,uint256)',
    'supportsInterface(bytes4)',
  ];
  const SPEC_EVENT = 'UpdateNode(uint256,address,address[],uint256[][],address[],uint256[][])';

  it('declares exactly the specification’s functions and event', async () => {
    const { abi } = await artifacts.readArtifact('IERC5521');
    const iface = new ethers.Interface(abi);
    const functions = iface.fragments
      .filter((f) => f.type === 'function')
      .map((f) => f.format('sighash'));
    const events = iface.fragments
      .filter((f) => f.type === 'event')
      .map((f) => f.format('sighash'));
    expect([...functions].sort()).to.deep.equal([...SPEC_FUNCTIONS].sort());
    expect(events).to.deep.equal([SPEC_EVENT]);
  });

  it('has the specification’s ERC-165 id, 0x74342b55', () => {
    const id = SPEC_FUNCTIONS.reduce((acc, sig) => acc ^ BigInt(ethers.id(sig).slice(0, 10)), 0n);
    expect('0x' + id.toString(16).padStart(8, '0')).to.equal('0x74342b55');
  });
});
