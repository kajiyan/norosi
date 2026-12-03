import { expect } from 'chai';
import { ethers, network } from 'hardhat';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type { GeoRelationalNFT, ERC5521Reference } from '../typechain-types';
import { getH3FromMillionths } from './helpers/h3Helper';

/**
 * ERC-5521 (Referable NFT) — what NOROSI claims, checked against the specification's own
 * Reference Implementation (contracts/test/ERC5521Reference.sol):
 *
 *  - NOROSI implements the spec's `IERC_5521` interface and says so through ERC-165.
 *  - NOROSI does not implement `TargetContract` (inbound notification from other contracts)
 *    and says so too, so a spec-compliant contract can still refer to NOROSI tokens.
 *  - NOROSI can read the reference graph of a spec-compliant contract.
 */
describe('ERC-5521 conformance and interop with the reference implementation', function () {
  let owner: HardhatEthersSigner;
  let geoNFT: GeoRelationalNFT;
  let ref: ERC5521Reference;
  let norosi: string;
  let refAddr: string;

  const PARENT: [bigint, bigint] = [35_678_900n, 139_766_100n];
  const CHILD: [bigint, bigint] = [35_690_000n, 139_700_000n];
  let parentId: bigint;
  let childId: bigint;

  /** ERC-165 id of an interface: XOR of its function selectors. */
  const interfaceId = (signatures: string[]): string =>
    '0x' +
    signatures
      .reduce((acc, sig) => acc ^ BigInt(ethers.id(sig).slice(0, 10)), 0n)
      .toString(16)
      .padStart(8, '0');

  const QUERIES = [
    'referringOf(address,uint256)',
    'referredOf(address,uint256)',
    'createdTimestampOf(address,uint256)',
    'supportsInterface(bytes4)',
  ];
  const IERC_5521_ID = interfaceId(['setNode(uint256,address[],uint256[][])', ...QUERIES]);
  const TARGET_CONTRACT_ID = interfaceId([
    'setNodeReferredExternal(address,uint256,uint256[])',
    ...QUERIES,
  ]);

  beforeEach(async function () {
    [owner] = await ethers.getSigners();
    const dateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    const geoMath = await (await ethers.getContractFactory('GeoMath')).deploy();
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    const fumi = await (
      await ethers.getContractFactory('Fumi')
    ).deploy(await dateTime.getAddress(), await icons.getAddress());
    const geoMetadata = await (
      await ethers.getContractFactory('GeoMetadata')
    ).deploy(await fumi.getAddress());
    geoNFT = await (
      await ethers.getContractFactory('GeoRelationalNFT')
    ).deploy(
      await geoMath.getAddress(),
      await geoMetadata.getAddress(),
      owner.address,
      owner.address,
      250,
    );
    ref = await (await ethers.getContractFactory('ERC5521Reference')).deploy('Ref', 'REF');
    norosi = await geoNFT.getAddress();
    refAddr = await ref.getAddress();

    await geoNFT.mint(...PARENT, 0, 1, 'parent', getH3FromMillionths(...PARENT));
    parentId = await geoNFT.encodeTokenId(...PARENT);
    await geoNFT.mintWithChain(
      [norosi],
      [parentId],
      ...CHILD,
      0,
      2,
      'child',
      getH3FromMillionths(...CHILD),
    );
    childId = await geoNFT.encodeTokenId(...CHILD);
  });

  describe('ERC-165', function () {
    it('the ids used here are the specification’s', function () {
      expect(IERC_5521_ID).to.equal('0x74342b55');
      expect(TARGET_CONTRACT_ID).to.equal('0x40997a20');
    });

    it('NOROSI answers true to IERC_5521, exactly like the reference implementation', async function () {
      expect(await geoNFT.supportsInterface(IERC_5521_ID)).to.equal(true);
      expect(await ref.supportsInterface(IERC_5521_ID)).to.equal(true);
    });

    it('NOROSI answers false to TargetContract (the reference implementation answers true)', async function () {
      expect(await geoNFT.supportsInterface(TARGET_CONTRACT_ID)).to.equal(false);
      expect(await ref.supportsInterface(TARGET_CONTRACT_ID)).to.equal(true);
    });

    it('no longer advertises 0x9f585a87, the meaningless id V1 returned as "ERC-5521"', async function () {
      expect(await geoNFT.supportsInterface('0x9f585a87')).to.equal(false);
    });

    it('still answers true to ERC-165 / ERC-721 / ERC-4906 / ERC-2981', async function () {
      for (const id of ['0x01ffc9a7', '0x80ac58cd', '0x49064906', '0x2a55205a']) {
        expect(await geoNFT.supportsInterface(id), id).to.equal(true);
      }
    });
  });

  describe('NOROSI’s own graph, read through the standard interface', function () {
    it('a relay is visible from both ends, and carries its mint timestamp', async function () {
      // This is all a standalone ERC-5521 consumer (e.g. an ERC-8034 royalty module) calls.
      expect(await geoNFT.referringOf(norosi, childId)).to.deep.equal([[norosi], [[parentId]]]);
      expect(await geoNFT.referredOf(norosi, parentId)).to.deep.equal([[norosi], [[childId]]]);
      expect(await geoNFT.referringOf(norosi, parentId)).to.deep.equal([[], []]);
      const block = await ethers.provider.getBlock('latest');
      expect(await geoNFT.createdTimestampOf(norosi, childId)).to.equal(block!.timestamp);
    });
  });

  describe('reading a spec-compliant contract through NOROSI', function () {
    beforeEach(async function () {
      await ref.safeMint(1, [], []);
      await ref.safeMint(2, [refAddr], [[1]]);
    });

    it('referringOf / referredOf / createdTimestampOf return the other contract’s data', async function () {
      // V1 sent its own address as the first argument and always got nothing back.
      expect(await geoNFT.referringOf(refAddr, 2)).to.deep.equal([[refAddr], [[1n]]]);
      expect(await geoNFT.referredOf(refAddr, 1)).to.deep.equal([[refAddr], [[2n]]]);
      expect(await geoNFT.createdTimestampOf(refAddr, 2)).to.equal(
        await ref.createdTimestampOf(refAddr, 2),
      );
      expect(await geoNFT.createdTimestampOf(refAddr, 2)).to.be.greaterThan(0n);
    });

    it('fits a token that refers to several contracts and tokens into the read budget', async function () {
      await ref.safeMint(
        3,
        [refAddr, norosi],
        [
          [1, 2],
          [parentId, childId],
        ],
      );
      expect(await geoNFT.referringOf(refAddr, 3)).to.deep.equal([
        [refAddr, norosi],
        [
          [1n, 2n],
          [parentId, childId],
        ],
      ]);
    });

    it('answers empty (not a revert) for a token the other contract does not have', async function () {
      expect(await geoNFT.referringOf(refAddr, 999)).to.deep.equal([[], []]);
      expect(await geoNFT.createdTimestampOf(refAddr, 999)).to.equal(0n);
    });
  });

  describe('an answer built to be expensive to read', function () {
    const word = (n: number): string => ethers.zeroPadValue(ethers.toBeHex(n), 32).slice(2);

    /** A contract that answers every call with `payload` (CODECOPY the payload, RETURN it). */
    async function answering(payload: string): Promise<string> {
      const data = payload.replace(/^0x/, '');
      const len = (data.length / 2).toString(16).padStart(4, '0');
      const target = ethers.Wallet.createRandom().address;
      await network.provider.send('hardhat_setCode', [
        target,
        `0x61${len}600e60003961${len}6000f3${data}`,
      ]);
      return target;
    }

    /**
     * `(address[], uint256[][])` in which all `outer` inner-array offsets point at ONE array of
     * `inner` elements: under 4,096 bytes on the wire, `outer × inner` words once decoded.
     * `addresses` makes the two outer lengths match, so the answer also passes the shape check.
     */
    function aliased(outer: number, inner: number, addresses = 0): string {
      let s = word(0x40) + word(0x60 + addresses * 32) + word(addresses);
      for (let i = 0; i < addresses; i++) s += word(i + 1);
      s += word(outer);
      for (let i = 0; i < outer; i++) s += word(outer * 32);
      s += word(inner);
      for (let i = 0; i < inner; i++) s += word(i + 1);
      return `0x${s}`;
    }

    it('costs the caller a bounded amount of gas, whatever its shape', async function () {
      // Without a decode budget the first of these cost 1,187,319 gas (713,668 of it inside
      // the decode); the last was the most expensive shape found by trying them all.
      const shapes: [number, number, number][] = [
        [61, 61, 0],
        [100, 20, 0],
        [5, 118, 0],
        [56, 5, 56],
      ];
      for (const [outer, inner, addresses] of shapes) {
        const payload = aliased(outer, inner, addresses);
        expect(payload.length / 2 - 1).to.be.lessThanOrEqual(4096);
        const target = await answering(payload);
        for (const read of [geoNFT.referringOf, geoNFT.referredOf]) {
          expect(await read.estimateGas(target, 1)).to.be.lessThan(260_000n);
        }
      }
      // Too expensive to decode means "no answer", like any other failure.
      const bomb = await answering(aliased(61, 61));
      expect(await geoNFT.referringOf(bomb, 1)).to.deep.equal([[], []]);
    });

    it('a caller short of gas can get "no answer" from a costly target, not a revert', async function () {
      // The read budget is a ceiling: only 63/64 of the caller's remaining gas is handed on.
      // A target that spends about 90,000 gas (a loop, 26 gas a turn) and then answers honestly:
      const answer = ethers.AbiCoder.defaultAbiCoder()
        .encode(['address[]', 'uint256[][]'], [[refAddr], [[1, 2, 3]]])
        .slice(2);
      const len = (answer.length / 2).toString(16).padStart(4, '0');
      const turns = Math.round(90_000 / 26)
        .toString(16)
        .padStart(4, '0');
      const costly = ethers.Wallet.createRandom().address;
      await network.provider.send('hardhat_setCode', [
        costly,
        `0x61${turns}5b600190038060035750` + `61${len}601b60003961${len}6000f3` + answer,
      ]);
      // Enough gas: the answer. (Measured: an answer from 124,300; empty from 76,200 to 117,200.)
      const read = (gasLimit: number) => geoNFT.referringOf.staticCall(costly, 1, { gasLimit });
      expect(await read(200_000)).to.deep.equal([[refAddr], [[1n, 2n, 3n]]]);
      // Too little for the target, enough for NOROSI to finish: empty, as the NatSpec says.
      expect(await read(100_000)).to.deep.equal([[], []]);
      // Less still: the whole call runs out of gas, which is what a caller usually sees.
      await expect(read(60_000)).to.be.rejected;
    });

    it('an honest answer that fills the 4,096 bytes is still read', async function () {
      const coder = ethers.AbiCoder.defaultAbiCoder();
      const address = (i: number): string => ethers.zeroPadValue(ethers.toBeHex(i + 1), 20);
      // The shapes that cost the most per byte: many contracts with one token each, many
      // contracts with none; and the one with the most ids.
      const answers: [string[], number[][]][] = [
        [
          Array.from({ length: 30 }, (_, i) => address(i)),
          Array.from({ length: 30 }, (_, i) => [i]),
        ],
        [Array.from({ length: 41 }, (_, i) => address(i)), Array.from({ length: 41 }, () => [])],
        [[address(0)], [Array.from({ length: 120 }, (_, i) => i)]],
      ];
      for (const [contracts, ids] of answers) {
        const payload = coder.encode(['address[]', 'uint256[][]'], [contracts, ids]);
        expect(payload.length / 2 - 1).to.be.within(3900, 4096);
        const [gotContracts, gotIds] = await geoNFT.referringOf(await answering(payload), 1);
        expect(gotContracts.map((c) => c.toLowerCase())).to.deep.equal(contracts);
        expect(gotIds.map((list) => list.map(Number))).to.deep.equal(ids);
      }
    });
  });

  describe('references across the two contracts', function () {
    it('a spec-compliant token can refer to a NOROSI token; NOROSI records nothing', async function () {
      // The reference implementation asks supportsInterface(TargetContract) first, gets false,
      // and skips the notification instead of reverting.
      await ref.safeMint(1, [norosi], [[parentId]]);
      expect(await ref.referringOf(refAddr, 1)).to.deep.equal([[norosi], [[parentId]]]);
      // NOROSI's relay graph is untouched: only relays are in it.
      expect(await geoNFT.referredOf(norosi, parentId)).to.deep.equal([[norosi], [[childId]]]);
      expect(await geoNFT.refCountOf(parentId)).to.equal(1n);
    });

    it('a contract built on the reference implementation cannot read NOROSI through its own forwarding', async function () {
      // The price of answering false to TargetContract: the reference implementation uses
      // that id as the gate for forwarded reads too. Known and accepted — the alternative is
      // accepting the unauthenticated notifications. Reading NOROSI directly works.
      await expect(ref.referringOf(norosi, childId)).to.be.revertedWith(
        'ERC_5521: target contract not supported',
      );
      await expect(ref.createdTimestampOf(norosi, childId)).to.be.revertedWith(
        'ERC_5521: target contract not supported',
      );
      expect(await geoNFT.referringOf(norosi, childId)).to.deep.equal([[norosi], [[parentId]]]);
    });

    it('setNodeReferredExternal (spec signature) is refused by name', async function () {
      await expect(
        geoNFT.setNodeReferredExternal(refAddr, 1, [parentId]),
      ).to.be.revertedWithCustomError(geoNFT, 'ExternalNotificationUnsupported');
    });

    it('a NOROSI token can refer to a spec-compliant token through setNode', async function () {
      await ref.safeMint(1, [], []);
      await expect(geoNFT.setNode(childId, [refAddr], [[1]])).to.emit(geoNFT, 'UpdateNode');
      expect(await geoNFT.referringOf(norosi, childId)).to.deep.equal([
        [norosi, refAddr],
        [[parentId], [1n]],
      ]);
      // One-way: NOROSI does not notify the other contract.
      expect(await ref.referredOf(refAddr, 1)).to.deep.equal([[], []]);
    });

    it('setNode cannot change the parent fixed at mint', async function () {
      await expect(geoNFT.setNode(childId, [norosi], [[childId]])).to.be.revertedWithCustomError(
        geoNFT,
        'SelfContractReferenceImmutable',
      );
    });
  });
});
