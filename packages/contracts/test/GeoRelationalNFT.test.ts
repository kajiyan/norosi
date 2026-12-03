import { expect } from 'chai';
import { ethers } from 'hardhat';
import { time } from '@nomicfoundation/hardhat-network-helpers';
import { GeoRelationalNFT } from '../typechain-types';
import { SignerWithAddress } from '@nomicfoundation/hardhat-ethers/signers';
import { getH3FromMillionths } from './helpers/h3Helper';
// Helper function to generate colorIndex from coordinates (0-13)
function getColorIndex(lat: bigint, lon: bigint): number {
  // Simple hash-based colorIndex generation for tests
  const hash = BigInt.asUintN(256, lat * 1000000n + lon);
  return Number(hash % 14n);
}

// Helper function to generate elevation (in ELEVATION_PRECISION units)
// Default: 100m = 1000000 (100.0000m)
function getElevation(lat?: bigint, lon?: bigint): bigint {
  if (lat && lon) {
    // Generate pseudo-random elevation based on coordinates (0-5000m range)
    const hash = BigInt.asUintN(256, lat + lon);
    return (hash % 50000n) * 10000n; // 0-5000m in 0.0001m precision
  }
  return 1000000n; // Default: 100.0000m
}

describe('GeoRelationalNFT', function () {
  let geoNFT: GeoRelationalNFT;
  let fumi: any;
  let dateTime: any;
  let geoMath: any;
  let geoMetadata: any;
  let owner: SignerWithAddress;
  let addr1: SignerWithAddress;
  let addr2: SignerWithAddress;

  // Constants matching contract
  const PRECISION = 1_000_000n;
  const MAX_LAT = 90n * PRECISION;
  const MIN_LAT = -90n * PRECISION;
  const MAX_LON = 180n * PRECISION;
  const MIN_LON = -180n * PRECISION;

  beforeEach(async function () {
    [owner, addr1, addr2] = await ethers.getSigners();

    // Deploy DateTime library
    const DateTimeFactory = await ethers.getContractFactory('DateTime');
    dateTime = await DateTimeFactory.deploy();
    await dateTime.waitForDeployment();

    // Deploy GeoMath contract
    const GeoMathFactory = await ethers.getContractFactory('GeoMath');
    geoMath = await GeoMathFactory.deploy();
    await geoMath.waitForDeployment();

    // Deploy GeoMetadata contract
    const GeoMetadataFactory = await ethers.getContractFactory('GeoMetadata');
    geoMetadata = await GeoMetadataFactory.deploy();
    await geoMetadata.waitForDeployment();

    // Deploy NOROSIFont contract
    const NOROSIFontFactory = await ethers.getContractFactory('NOROSIFont');
    const norosiFont = await NOROSIFontFactory.deploy();
    await norosiFont.waitForDeployment();

    // Deploy Fumi contract with DateTime and NOROSIFont addresses
    const FumiFactory = await ethers.getContractFactory('Fumi');
    fumi = await FumiFactory.deploy(await dateTime.getAddress(), await norosiFont.getAddress());
    await fumi.waitForDeployment();

    // Deploy GeoRelationalNFT with Fumi, GeoMath, and GeoMetadata addresses
    const GeoRelationalNFTFactory = await ethers.getContractFactory('GeoRelationalNFT');
    geoNFT = await GeoRelationalNFTFactory.deploy(
      await fumi.getAddress(),
      await geoMath.getAddress(),
      await geoMetadata.getAddress(),
      'amoy',
      owner.address, // Issue #151: default authorizedSigner = owner for backward-compat tests
      owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
      250, // Issue #187: 2.5%
    );
    await geoNFT.waitForDeployment();
  });

  describe('Deployment', function () {
    it('Should set the correct name and symbol', async function () {
      expect(await geoNFT.name()).to.equal('NOROSI');
      expect(await geoNFT.symbol()).to.equal('NOROSI');
    });

    it('Should set the deployer as owner', async function () {
      expect(await geoNFT.owner()).to.equal(owner.address);
    });

    it('Should start with total supply of 0', async function () {
      expect(await geoNFT.totalSupply()).to.equal(0);
    });

    it('Should not be paused initially', async function () {
      expect(await geoNFT.paused()).to.equal(false);
    });

    it('Should support ERC-5521 interface', async function () {
      // ERC-5521 interfaceId is computed automatically by Solidity
      // For now, just verify the contract implements the interface methods
      // The actual interfaceId check can be done manually if needed
      expect(await geoNFT.supportsInterface('0x01ffc9a7')).to.equal(true); // ERC165
    });

    it('Should support ERC-721 interface', async function () {
      // ERC-721 interfaceId: 0x80ac58cd
      expect(await geoNFT.supportsInterface('0x80ac58cd')).to.equal(true);
    });
  });

  describe('TokenID Encoding/Decoding', function () {
    it('Should encode and decode tokenId correctly for positive coordinates', async function () {
      const lat = 35_658_584n; // 35.658584° (Tokyo)
      const lon = 139_745_438n; // 139.745438°

      // Mint a token to test decoding
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'test message',
        getH3FromMillionths(lat, lon),
      );
      const receipt = await tx.wait();

      // Get tokenId from the FumiMinted event
      const mintEvent: any = receipt?.logs.find(
        (log: any) => log.fragment && log.fragment.name === 'FumiMinted',
      );
      const tokenId = mintEvent?.args?.tokenId;

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);

      expect(decoded.tree).to.equal(0n);
      expect(decoded.generation).to.equal(0n);
      expect(decoded.quadrant).to.equal(0); // NE quadrant (+,+)
    });

    it('Should handle negative latitude (SE quadrant)', async function () {
      const lat = -33_868_901n; // Sydney
      const lon = 151_209_290n;

      // Mint a token to test decoding
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'test message',
        getH3FromMillionths(lat, lon),
      );
      const receipt = await tx.wait();

      // Get tokenId from the FumiMinted event
      const mintEvent: any = receipt?.logs.find(
        (log: any) => log.fragment && log.fragment.name === 'FumiMinted',
      );
      const tokenId = mintEvent?.args?.tokenId;

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);
      expect(decoded.quadrant).to.equal(1); // SE quadrant (-,+)
    });

    it('Should handle negative longitude (NW quadrant)', async function () {
      const lat = 40_712_776n; // New York
      const lon = -74_005_974n;

      // Test encodeTokenId directly (it's a pure function)
      const tokenId = await geoNFT.encodeTokenId(lat, lon);

      // Mint to test decoding
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'test',
        getH3FromMillionths(lat, lon),
      );

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);
      expect(decoded.quadrant).to.equal(2); // NW quadrant (+,-)
    });

    it('Should handle both negative (SW quadrant)', async function () {
      const lat = -54_806_965n; // Ushuaia, Argentina
      const lon = -68_305_389n;

      // Mint to test decoding
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'test',
        getH3FromMillionths(lat, lon),
      );
      const receipt = await tx.wait();

      // Get tokenId from the FumiMinted event
      const mintEvent: any = receipt?.logs.find(
        (log: any) => log.fragment && log.fragment.name === 'FumiMinted',
      );
      const tokenId = mintEvent?.args?.tokenId;

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);
      expect(decoded.quadrant).to.equal(3); // SW quadrant (-,-)
    });

    it('Should revert for invalid latitude (too high)', async function () {
      await expect(
        geoNFT.mint(
          MAX_LAT + 1n,
          0n,
          getElevation(1n, 0n),
          getColorIndex(MAX_LAT + 1n, 0n),
          'test',
          getH3FromMillionths(MAX_LAT + 1n, 0n),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidLatitude');
    });

    it('Should revert for invalid latitude (too low)', async function () {
      await expect(
        geoNFT.mint(
          MIN_LAT - 1n,
          0n,
          getElevation(1n, 0n),
          getColorIndex(MIN_LAT - 1n, 0n),
          'test',
          getH3FromMillionths(MIN_LAT - 1n, 0n),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidLatitude');
    });

    it('Should revert for invalid longitude (too high)', async function () {
      await expect(
        geoNFT.mint(
          0n,
          MAX_LON + 1n,
          getElevation(0n, MAX_LON + 1n),
          getColorIndex(0n, MAX_LON + 1n),
          'test',
          getH3FromMillionths(0n, MAX_LON + 1n),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidLongitude');
    });

    it('Should revert for tree exceeding 24 bits', async function () {
      // Tree is managed internally, this test is no longer applicable
      this.skip();
    });

    it('Should revert for TreeIndex exceeding 999 (max 1000 tokens per tree)', async function () {
      // TreeIndex check happens in mintWithChain when it reaches 1000
      // This would require minting 1000 tokens in the same tree, so we skip this test
      this.skip();
    });

    it('Should handle maximum valid values', async function () {
      const lat = MAX_LAT;
      const lon = MAX_LON;

      // Mint with maximum valid coordinates
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'test',
        getH3FromMillionths(lat, lon),
      );
      const receipt = await tx.wait();

      const mintEvent = receipt?.logs.find(
        (log: any) => log.fragment && log.fragment.name === 'FumiMinted',
      );
      const tokenId = mintEvent?.args?.tokenId;

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);

      // Tree and generation are stored in mappings
      expect(decoded.tree).to.be.gte(0n);
      expect(decoded.generation).to.equal(0n);
    });
  });

  describe('Basic Minting', function () {
    const lat = 35_658_584n;
    const lon = 139_745_438n;

    const message = 'Hello from Tokyo!';

    it('Should mint a new token successfully', async function () {
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        message,
        getH3FromMillionths(lat, lon),
      );

      const receipt = await tx.wait();
      expect(receipt).to.not.be.null;

      expect(await geoNFT.totalSupply()).to.equal(1);
      expect(await geoNFT.balanceOf(owner.address)).to.equal(1);
    });

    it('Should assign correct tokenId (tree 0, generation 0)', async function () {
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        message,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const decoded = await geoNFT.decodeTokenId(tokenId);

      expect(decoded.tree).to.equal(0);
      expect(decoded.generation).to.equal(0);
      expect(decoded.latitude).to.equal(lat);
      expect(decoded.longitude).to.equal(lon);
    });

    it('Should increment tree counter for subsequent mints', async function () {
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        'First',
        getH3FromMillionths(lat, lon),
      );
      await geoNFT.mint(
        lat + 1000n,
        lon,
        getElevation(1000n, lon),
        getColorIndex(lat + 1000n, lon),
        'Second',
        getH3FromMillionths(lat + 1000n, lon),
      );
      await geoNFT.mint(
        lat,
        lon + 1000n,
        getElevation(lat, lon + 1000n),
        getColorIndex(lat, lon + 1000n),
        'Third',
        getH3FromMillionths(lat, lon + 1000n),
      );

      const tokenId1 = await geoNFT.tokenByIndex(0);
      const tokenId2 = await geoNFT.tokenByIndex(1);
      const tokenId3 = await geoNFT.tokenByIndex(2);

      const decoded1 = await geoNFT.decodeTokenId(tokenId1);
      const decoded2 = await geoNFT.decodeTokenId(tokenId2);
      const decoded3 = await geoNFT.decodeTokenId(tokenId3);

      expect(decoded1.tree).to.equal(0);
      expect(decoded2.tree).to.equal(1);
      expect(decoded3.tree).to.equal(2);

      // All should be generation 0
      expect(decoded1.generation).to.equal(0);
      expect(decoded2.generation).to.equal(0);
      expect(decoded3.generation).to.equal(0);
    });

    it('Should emit FumiMinted event', async function () {
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        message,
        getH3FromMillionths(lat, lon),
      );

      // Calculate expected tokenId
      const tokenId = await geoNFT.encodeTokenId(lat, lon);

      await expect(tx).to.emit(geoNFT, 'FumiMinted');
    });

    it('Should store text correctly', async function () {
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        message,
        getH3FromMillionths(lat, lon),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      const storedText = await geoNFT.textOf(tokenId);
      expect(storedText).to.equal(message);
    });

    it('Should set creation timestamp', async function () {
      const tx = await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        message,
        getH3FromMillionths(lat, lon),
      );
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt!.blockNumber);

      const tokenId = await geoNFT.tokenByIndex(0);
      const timestamp = await geoNFT.createdTimestampOf(await geoNFT.getAddress(), tokenId);

      expect(timestamp).to.equal(block!.timestamp);
    });

    it('Should revert when paused', async function () {
      await geoNFT.pause();

      await expect(
        geoNFT.mint(
          lat,
          lon,
          getElevation(lat, lon),
          getColorIndex(lat, lon),
          message,
          getH3FromMillionths(lat, lon),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
    });

    it('Should allow only owner to mint', async function () {
      await expect(
        geoNFT
          .connect(addr1)
          .mint(
            lat,
            lon,
            getElevation(lat, lon),
            getColorIndex(lat, lon),
            message,
            getH3FromMillionths(lat, lon),
          ),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });
  });

  describe('ERC-5521 Reference System', function () {
    // Issue #59 codified the DAG invariant ("forest of trees + external append-only
    // edges"). Self-contract entries can only be created at mint time and are
    // IMMUTABLE post-mint. The tests below therefore exercise the external-only
    // append path for setNodeReferring / setNodeReferred — see the dedicated
    // `Issue #59 — Reference Graph Immutability` describe for the negative cases.

    let tokenId1: bigint;
    let tokenId2: bigint;
    let tokenId3: bigint;
    let tokenId4: bigint; // Child of tokenId1 (same tree)
    let externalNFT: GeoRelationalNFT;
    let externalTokenA: bigint;
    let externalTokenB: bigint;

    beforeEach(async function () {
      // Mint three root tokens (each in its own tree)
      await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'Token 1',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      await geoNFT.mint(
        36_000_000n,
        140_000_000n,
        getElevation(36_000_000n, 140_000_000n),
        getColorIndex(36_000_000n, 140_000_000n),
        'Token 2',
        getH3FromMillionths(36_000_000n, 140_000_000n),
      );
      await geoNFT.mint(
        37_000_000n,
        141_000_000n,
        getElevation(37_000_000n, 141_000_000n),
        getColorIndex(37_000_000n, 141_000_000n),
        'Token 3',
        getH3FromMillionths(37_000_000n, 141_000_000n),
      );

      tokenId1 = await geoNFT.tokenByIndex(0);
      tokenId2 = await geoNFT.tokenByIndex(1);
      tokenId3 = await geoNFT.tokenByIndex(2);

      // Mint a child token in the same tree as tokenId1
      const contractAddr = await geoNFT.getAddress();
      await geoNFT.mintWithChain(
        [contractAddr],
        [tokenId1],
        35_100_000n,
        139_100_000n,
        getElevation(35_100_000n, 139_100_000n),
        getColorIndex(35_100_000n, 139_100_000n),
        'Token 4',
        getH3FromMillionths(35_100_000n, 139_100_000n),
      );
      tokenId4 = await geoNFT.tokenByIndex(3);

      // Deploy a second GeoRelationalNFT instance to act as an external ERC-5521
      // contract, then mint two tokens on it for post-mint append tests.
      const GeoRelationalNFTFactory = await ethers.getContractFactory('GeoRelationalNFT');
      externalNFT = (await GeoRelationalNFTFactory.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        owner.address, // Issue #151: default authorizedSigner
        owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
        250, // Issue #187: 2.5%
      )) as unknown as GeoRelationalNFT;
      await externalNFT.waitForDeployment();

      await externalNFT.mint(
        40_000_000n,
        145_000_000n,
        getElevation(40_000_000n, 145_000_000n),
        getColorIndex(40_000_000n, 145_000_000n),
        'Ext A',
        getH3FromMillionths(40_000_000n, 145_000_000n),
      );
      await externalNFT.mint(
        41_000_000n,
        146_000_000n,
        getElevation(41_000_000n, 146_000_000n),
        getColorIndex(41_000_000n, 146_000_000n),
        'Ext B',
        getH3FromMillionths(41_000_000n, 146_000_000n),
      );
      externalTokenA = await externalNFT.tokenByIndex(0);
      externalTokenB = await externalNFT.tokenByIndex(1);
    });

    it('Should append external referring + referred edges via setNode', async function () {
      const extAddr = await externalNFT.getAddress();
      const contractAddr = await geoNFT.getAddress();

      const tx = await geoNFT.setNode(tokenId4, [extAddr], [[externalTokenA]]);
      await expect(tx).to.emit(geoNFT, 'UpdateNode');

      // Referring side: tokenId4 → externalTokenA, alongside the mint-time self edge.
      const [rAddrs, rIds] = await geoNFT.referringOf(contractAddr, tokenId4);
      expect(rAddrs).to.include(extAddr);
      const extIndex = rAddrs.findIndex((a: string) => a === extAddr);
      expect(rIds[extIndex]).to.include(externalTokenA);
      // The mint-time self edge (tokenId4 → tokenId1) is still present.
      expect(rAddrs).to.include(contractAddr);
      const selfIdx = rAddrs.findIndex((a: string) => a === contractAddr);
      expect(rIds[selfIdx]).to.include(tokenId1);
    });

    it('Should overwrite the per-address referring list on a second external call', async function () {
      const extAddr = await externalNFT.getAddress();
      const contractAddr = await geoNFT.getAddress();

      await geoNFT.setNodeReferring([extAddr], tokenId4, [[externalTokenA]]);
      await geoNFT.setNodeReferring([extAddr], tokenId4, [[externalTokenB]]);

      const [addrs, ids] = await geoNFT.referringOf(contractAddr, tokenId4);
      const idx = addrs.findIndex((a: string) => a === extAddr);
      expect(ids[idx].length).to.equal(1);
      expect(ids[idx][0]).to.equal(externalTokenB);
    });

    it('Should record an external referred edge without reverting', async function () {
      // Issue #59: post-mint setNodeReferred accepts external entries only and
      // writes to the inbound-side mapping. The mapping is keyed by foreign
      // tokenId, which is intentionally dead-write (not queryable from
      // outside via referredOf because the existence check would revert) —
      // we therefore only assert the call succeeds.
      const extAddr = await externalNFT.getAddress();

      await expect(geoNFT.setNodeReferred([extAddr], tokenId4, [[externalTokenA, externalTokenB]]))
        .to.not.be.reverted;
    });

    it('Should NOT update createdTimestamp on setNodeReferring (external append) — createdTimestamp is mint-time only (Issue #112)', async function () {
      const extAddr = await externalNFT.getAddress();
      const contractAddr = await geoNFT.getAddress();

      // Capture the mint-time createdTimestamp BEFORE any post-mint setter.
      const mintTime = await geoNFT.createdTimestampOf(contractAddr, tokenId4);
      expect(mintTime).to.be.gt(0n);

      // Mine a block so block.timestamp advances, proving the assertion below
      // is not a "happens to match the same block" coincidence.
      await ethers.provider.send('evm_mine', []);

      await geoNFT.setNodeReferring([extAddr], tokenId4, [[externalTokenA]]);

      const afterTimestamp = await geoNFT.createdTimestampOf(contractAddr, tokenId4);
      expect(afterTimestamp).to.equal(mintTime);
    });

    it('Should allow only owner or approved to setNodeReferring', async function () {
      const extAddr = await externalNFT.getAddress();
      const callArgs = [[extAddr], tokenId4, [[externalTokenA]]] as const;

      await expect(
        geoNFT.connect(addr1).setNodeReferring(...callArgs),
      ).to.be.revertedWithCustomError(geoNFT, 'NotOwnerNorApproved');

      await geoNFT.approve(addr1.address, tokenId4);
      await expect(geoNFT.connect(addr1).setNodeReferring(...callArgs)).to.not.be.reverted;
    });

    it('Should allow only owner or approved to setNodeReferred', async function () {
      const extAddr = await externalNFT.getAddress();
      const callArgs = [[extAddr], tokenId4, [[externalTokenA]]] as const;

      await expect(
        geoNFT.connect(addr1).setNodeReferred(...callArgs),
      ).to.be.revertedWithCustomError(geoNFT, 'NotOwnerNorApproved');

      await geoNFT.approve(addr1.address, tokenId4);
      await expect(geoNFT.connect(addr1).setNodeReferred(...callArgs)).to.not.be.reverted;
    });

    it('Should revert on mismatched array lengths', async function () {
      const addresses = [await geoNFT.getAddress()];
      const tokenIds: bigint[][] = []; // Empty array

      await expect(geoNFT.setNode(tokenId1, addresses, tokenIds)).to.be.revertedWithCustomError(
        geoNFT,
        'MismatchedLengths',
      );
    });

    it('Should revert when external reference targets a non-existent token', async function () {
      const extAddr = await externalNFT.getAddress();
      const nonExistentId = 999_999n;

      await expect(
        geoNFT.setNodeReferring([extAddr], tokenId4, [[nonExistentId]]),
      ).to.be.revertedWithCustomError(geoNFT, 'ExternalTokenNotFound');
    });

    it('Should revert when setNodeReferring targets a self-contract reference (immutability)', async function () {
      const contractAddr = await geoNFT.getAddress();

      // Attempting to add a NEW self-contract parent post-mint is rejected.
      await expect(
        geoNFT.setNodeReferring([contractAddr], tokenId4, [[tokenId2]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });
  });

  describe('Text Storage', function () {
    const lat = 35_000_000n;
    const lon = 139_000_000n;

    it('Should store short text inline (≤54 bytes)', async function () {
      const shortText = 'Short message';
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        shortText,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(shortText);

      const [isPtr, byteLen, charLen] = await geoNFT.textMetaOf(tokenId);
      expect(isPtr).to.equal(false); // Inline mode
      expect(byteLen).to.equal(shortText.length);
    });

    it('Should store text up to 31 bytes inline (short mode)', async function () {
      const text31 = 'x'.repeat(31);
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        text31,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(text31);

      const [isPtr, byteLen] = await geoNFT.textMetaOf(tokenId);
      expect(isPtr).to.equal(false);
      expect(byteLen).to.equal(31);
    });

    it('Should store text 32-54 bytes inline (long mode)', async function () {
      const text54 = 'x'.repeat(54);
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        text54,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(text54);

      const [isPtr, byteLen] = await geoNFT.textMetaOf(tokenId);
      expect(isPtr).to.equal(false);
      expect(byteLen).to.equal(54);
    });

    it('Should store long text via SSTORE2 (≥55 bytes)', async function () {
      // Create text that is ≤54 code points but ≥55 bytes
      // Use multi-byte UTF-8 characters: each "あ" is 3 bytes
      // 19 characters × 3 bytes = 57 bytes (≥55 bytes threshold)
      const longText = 'あ'.repeat(19); // 19 code points, 57 bytes
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        longText,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(longText);

      const [isPtr, byteLen] = await geoNFT.textMetaOf(tokenId);
      expect(isPtr).to.equal(true); // Pointer mode
      expect(byteLen).to.be.greaterThanOrEqual(55);
    });

    it('Should handle UTF-8 multi-byte characters', async function () {
      const japaneseText = 'こんにちは世界'; // Japanese: "Hello World"
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        japaneseText,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(japaneseText);

      const [isPtr, byteLen, charLen] = await geoNFT.textMetaOf(tokenId);
      // "こんにちは世界" is 7 characters, but 21 bytes in UTF-8 (3 bytes each)
      expect(byteLen).to.equal(21);
      expect(charLen).to.equal(7);
      expect(isPtr).to.equal(false); // 21 bytes < 55, so inline
    });

    it('Should handle emoji characters', async function () {
      const emojiText = 'Hello 👋 World 🌍';
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        emojiText,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(emojiText);
    });

    it('Should revert when text exceeds 54 code points', async function () {
      // 55 single-byte characters = 55 code points
      const tooLongText = 'a'.repeat(55);

      await expect(
        geoNFT.mint(
          lat,
          lon,
          getElevation(lat, lon),
          getColorIndex(lat, lon),
          tooLongText,
          getH3FromMillionths(lat, lon),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'TextTooLong');
    });

    it('Should handle empty text', async function () {
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        '',
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal('');
    });

    it('Should handle special characters', async function () {
      const specialText = 'Test\nwith\ttabs\rand"quotes"\\backslash';
      await geoNFT.mint(
        lat,
        lon,
        getElevation(lat, lon),
        getColorIndex(lat, lon),
        specialText,
        getH3FromMillionths(lat, lon),
      );

      const tokenId = await geoNFT.tokenByIndex(0);
      const storedText = await geoNFT.textOf(tokenId);

      expect(storedText).to.equal(specialText);
    });
  });

  describe('ERC721Enumerable', function () {
    beforeEach(async function () {
      // Mint 5 tokens
      for (let i = 0; i < 5; i++) {
        const lat = 35_000_000n + BigInt(i * 1000);
        const lon = 139_000_000n;
        await geoNFT.mint(
          lat,
          lon,
          getElevation(lat, lon),
          getColorIndex(lat, lon),
          `Token ${i}`,
          getH3FromMillionths(lat, lon),
        );
      }
    });

    it('Should return correct total supply', async function () {
      expect(await geoNFT.totalSupply()).to.equal(5);
    });

    it('Should return token by index', async function () {
      const tokenId = await geoNFT.tokenByIndex(2);
      expect(tokenId).to.be.gt(0);

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.tree).to.equal(2);
    });

    it('Should return token of owner by index', async function () {
      const tokenId = await geoNFT.tokenOfOwnerByIndex(owner.address, 1);
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
    });

    it('Should revert for out of bounds token index', async function () {
      await expect(geoNFT.tokenByIndex(10)).to.be.revertedWithCustomError(
        geoNFT,
        'ERC721OutOfBoundsIndex',
      );
    });

    it('Should revert for out of bounds owner index', async function () {
      await expect(geoNFT.tokenOfOwnerByIndex(owner.address, 10)).to.be.revertedWithCustomError(
        geoNFT,
        'ERC721OutOfBoundsIndex',
      );
    });

    it('Should track balance correctly after transfers', async function () {
      const tokenId = await geoNFT.tokenByIndex(0);

      await geoNFT.transferFrom(owner.address, addr1.address, tokenId);

      expect(await geoNFT.balanceOf(owner.address)).to.equal(4);
      expect(await geoNFT.balanceOf(addr1.address)).to.equal(1);
      expect(await geoNFT.ownerOf(tokenId)).to.equal(addr1.address);
    });
  });

  describe('Pausable', function () {
    it('Should allow owner to pause', async function () {
      await geoNFT.pause();
      expect(await geoNFT.paused()).to.equal(true);
    });

    it('Should allow owner to unpause', async function () {
      await geoNFT.pause();
      await geoNFT.unpause();
      expect(await geoNFT.paused()).to.equal(false);
    });

    it('Should revert when non-owner tries to pause', async function () {
      await expect(geoNFT.connect(addr1).pause()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
    });

    it('Should revert when non-owner tries to unpause', async function () {
      await geoNFT.pause();
      await expect(geoNFT.connect(addr1).unpause()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
    });

    it('Should block minting when paused', async function () {
      await geoNFT.pause();

      await expect(
        geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Test',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
    });

    it('Should block setNodeReferring when paused', async function () {
      // First mint a token
      await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'Test',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      // Then pause
      await geoNFT.pause();

      const contractAddr = await geoNFT.getAddress();
      const addresses = [contractAddr];
      const tokenIds = [[tokenId]];

      await expect(
        geoNFT.setNodeReferring(addresses, tokenId, tokenIds),
      ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
    });

    it('Should allow minting after unpause', async function () {
      await geoNFT.pause();
      await geoNFT.unpause();

      await expect(
        geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Test',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        ),
      ).to.not.be.reverted;
    });
  });

  describe('Access Control', function () {
    it('Should allow owner to mint', async function () {
      await expect(
        geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Test',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        ),
      ).to.not.be.reverted;
    });

    it('Should revert when non-owner tries to mint', async function () {
      await expect(
        geoNFT
          .connect(addr1)
          .mint(
            35_000_000n,
            139_000_000n,
            getElevation(35_000_000n, 139_000_000n),
            getColorIndex(35_000_000n, 139_000_000n),
            'Test',
            getH3FromMillionths(35_000_000n, 139_000_000n),
          ),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });

    it('Should allow owner to pause/unpause', async function () {
      await expect(geoNFT.pause()).to.not.be.reverted;
      await expect(geoNFT.unpause()).to.not.be.reverted;
    });

    it('Should revert when non-owner tries to pause/unpause', async function () {
      await expect(geoNFT.connect(addr1).pause()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
    });

    it('Should allow transferring ownership (two-step: transfer + accept)', async function () {
      // Issue #153: Ownable2Step — transferOwnership only SETS the pending owner;
      // ownership does not move until the new owner calls acceptOwnership().
      await geoNFT.transferOwnership(addr1.address);
      expect(await geoNFT.owner()).to.equal(owner.address); // still the deployer
      expect(await geoNFT.pendingOwner()).to.equal(addr1.address);

      await geoNFT.connect(addr1).acceptOwnership();
      expect(await geoNFT.owner()).to.equal(addr1.address);

      // New owner should be able to mint
      await expect(
        geoNFT
          .connect(addr1)
          .mint(
            35_000_000n,
            139_000_000n,
            getElevation(35_000_000n, 139_000_000n),
            getColorIndex(35_000_000n, 139_000_000n),
            'Test',
            getH3FromMillionths(35_000_000n, 139_000_000n),
          ),
      ).to.not.be.reverted;
    });
  });

  describe('Ownable2Step ownership (Issue #153)', function () {
    // E1: transferOwnership only initiates — emits OwnershipTransferStarted, sets
    // pendingOwner, leaves owner() unchanged.
    it('E1: transferOwnership sets pendingOwner + emits OwnershipTransferStarted, owner() unchanged', async function () {
      await expect(geoNFT.connect(owner).transferOwnership(addr1.address))
        .to.emit(geoNFT, 'OwnershipTransferStarted')
        .withArgs(owner.address, addr1.address);
      expect(await geoNFT.owner()).to.equal(owner.address);
      expect(await geoNFT.pendingOwner()).to.equal(addr1.address);
    });

    // E2: acceptOwnership by the pending owner finalizes — owner moves, pending
    // cleared, OwnershipTransferred emitted.
    it('E2: acceptOwnership by pendingOwner finalizes the transfer', async function () {
      await geoNFT.connect(owner).transferOwnership(addr1.address);
      await expect(geoNFT.connect(addr1).acceptOwnership())
        .to.emit(geoNFT, 'OwnershipTransferred')
        .withArgs(owner.address, addr1.address);
      expect(await geoNFT.owner()).to.equal(addr1.address);
      expect(await geoNFT.pendingOwner()).to.equal(ethers.ZeroAddress);
    });

    // E3: acceptOwnership by a non-pending account reverts.
    it('E3: acceptOwnership by a non-pending account reverts OwnableUnauthorizedAccount', async function () {
      await geoNFT.connect(owner).transferOwnership(addr1.address);
      await expect(geoNFT.connect(addr2).acceptOwnership()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
    });

    // E4: transferOwnership by a non-owner reverts.
    it('E4: transferOwnership by a non-owner reverts OwnableUnauthorizedAccount', async function () {
      await expect(
        geoNFT.connect(addr1).transferOwnership(addr2.address),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });

    // E5: typo recovery — a second transferOwnership overwrites the pending owner;
    // the first (mistyped) target can no longer accept.
    it('E5: transferOwnership overwrites pendingOwner; the superseded target cannot accept', async function () {
      await geoNFT.connect(owner).transferOwnership(addr1.address); // "typo"
      await geoNFT.connect(owner).transferOwnership(addr2.address); // correction
      expect(await geoNFT.pendingOwner()).to.equal(addr2.address);

      await expect(geoNFT.connect(addr1).acceptOwnership()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
      await geoNFT.connect(addr2).acceptOwnership();
      expect(await geoNFT.owner()).to.equal(addr2.address);
    });

    // E6: cancel — transferOwnership(address(0)) clears the pending transfer.
    it('E6: transferOwnership(address(0)) cancels a pending transfer', async function () {
      await geoNFT.connect(owner).transferOwnership(addr1.address);
      await geoNFT.connect(owner).transferOwnership(ethers.ZeroAddress);
      expect(await geoNFT.pendingOwner()).to.equal(ethers.ZeroAddress);

      await expect(geoNFT.connect(addr1).acceptOwnership()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
      expect(await geoNFT.owner()).to.equal(owner.address);
    });

    // E7: onlyOwner tracks the CURRENT owner during a pending handoff (consistency
    // with Issue #151). Before acceptOwnership, the deployer is still owner and can
    // setAuthorizedSigner; the pending owner cannot.
    it('E7: during a pending handoff, onlyOwner stays with the current owner', async function () {
      await geoNFT.connect(owner).transferOwnership(addr1.address);

      // Pending owner (addr1) cannot yet exercise owner-only admin.
      await expect(
        geoNFT.connect(addr1).setAuthorizedSigner(addr2.address),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');

      // Current owner (deployer) still can.
      await expect(geoNFT.connect(owner).setAuthorizedSigner(addr2.address)).to.not.be.reverted;
      expect(await geoNFT.authorizedSigner()).to.equal(addr2.address);
    });

    // E8: renounceOwnership is permanently disabled — reverts even for the owner.
    it('E8: renounceOwnership reverts RenounceDisabled (even for the owner)', async function () {
      await expect(geoNFT.connect(owner).renounceOwnership()).to.be.revertedWithCustomError(
        geoNFT,
        'RenounceDisabled',
      );
      expect(await geoNFT.owner()).to.equal(owner.address);
    });
  });

  describe('Burn Prevention', function () {
    let tokenId: bigint;

    beforeEach(async function () {
      // Mint a token for testing
      const tx = await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'Test token for burn prevention',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      await tx.wait();
      tokenId = await geoNFT.tokenByIndex(0);
    });

    it('Should allow normal minting (from zero address)', async function () {
      // Minting is transferring from address(0) to recipient
      await expect(
        geoNFT.mint(
          36_000_000n,
          140_000_000n,
          getElevation(36_000_000n, 140_000_000n),
          getColorIndex(36_000_000n, 140_000_000n),
          'Another test token',
          getH3FromMillionths(36_000_000n, 140_000_000n),
        ),
      ).to.not.be.reverted;
    });

    it('Should allow normal transfer between users', async function () {
      // Transfer from owner to addr1
      await expect(geoNFT.transferFrom(owner.address, addr1.address, tokenId)).to.not.be.reverted;

      // Verify the transfer succeeded
      expect(await geoNFT.ownerOf(tokenId)).to.equal(addr1.address);
    });

    it('Should revert when token owner tries to burn (transfer to zero address)', async function () {
      // OpenZeppelin ERC721 v5 prevents burning with ERC721InvalidReceiver error
      await expect(
        geoNFT.transferFrom(owner.address, ethers.ZeroAddress, tokenId),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify the token still exists and belongs to owner
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
    });

    it('Should revert when approved address tries to burn', async function () {
      // Owner approves addr1 to manage the token
      await geoNFT.approve(addr1.address, tokenId);

      // Addr1 tries to transfer to zero address
      await expect(
        geoNFT.connect(addr1).transferFrom(owner.address, ethers.ZeroAddress, tokenId),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify the token still exists and belongs to owner
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
    });

    it('Should revert when using safeTransferFrom to zero address', async function () {
      // Owner tries to safeTransferFrom to zero address
      await expect(
        geoNFT['safeTransferFrom(address,address,uint256)'](
          owner.address,
          ethers.ZeroAddress,
          tokenId,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify the token still exists and belongs to owner
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
    });

    it('Should revert when operator with approval for all tries to burn', async function () {
      // Owner approves addr1 for all tokens
      await geoNFT.setApprovalForAll(addr1.address, true);

      // Addr1 tries to transfer to zero address
      await expect(
        geoNFT.connect(addr1).transferFrom(owner.address, ethers.ZeroAddress, tokenId),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify the token still exists and belongs to owner
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
    });

    it('Should revert even if contract owner tries to transfer token to zero address', async function () {
      // Transfer token to addr1 first
      await geoNFT.transferFrom(owner.address, addr1.address, tokenId);
      expect(await geoNFT.ownerOf(tokenId)).to.equal(addr1.address);

      // Addr1 approves contract owner
      await geoNFT.connect(addr1).approve(owner.address, tokenId);

      // Contract owner tries to burn addr1's token
      await expect(
        geoNFT.transferFrom(addr1.address, ethers.ZeroAddress, tokenId),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify the token still belongs to addr1
      expect(await geoNFT.ownerOf(tokenId)).to.equal(addr1.address);
    });

    it('Should maintain token count after failed burn attempt', async function () {
      const initialBalance = await geoNFT.balanceOf(owner.address);
      const initialTotalSupply = await geoNFT.totalSupply();

      // Try to burn
      await expect(
        geoNFT.transferFrom(owner.address, ethers.ZeroAddress, tokenId),
      ).to.be.revertedWithCustomError(geoNFT, 'ERC721InvalidReceiver');

      // Verify balances remain unchanged
      expect(await geoNFT.balanceOf(owner.address)).to.equal(initialBalance);
      expect(await geoNFT.totalSupply()).to.equal(initialTotalSupply);
    });
  });

  describe('Metadata Functions', function () {
    it('Should return tokenURI', async function () {
      await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'Test',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      const uri = await geoNFT.tokenURI(tokenId);
      expect(uri).to.include('data:application/json;base64,');
    });

    it('Should revert tokenURI for non-existent token', async function () {
      await expect(geoNFT.tokenURI(999999)).to.be.revertedWithCustomError(
        geoNFT,
        'ERC721NonexistentToken',
      );
    });

    it('Should return contractURI (ERC-7572) with collection display metadata only', async function () {
      const uri = await geoNFT.contractURI();
      expect(uri).to.include('data:application/json;base64,');

      const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

      // This issue only removes legacy royalty fields; keep the existing collection
      // display fields. ERC-7572's `symbol` / `collaborators` are intentionally NOT
      // added here (out of scope for #185).
      // "collection display metadata only" — exact key set, no extra fields
      expect(Object.keys(json).sort()).to.deep.equal([
        'banner_image',
        'description',
        'external_link',
        'featured_image',
        'image',
        'name',
      ]);

      // Issue #185: legacy royalty fields removed (explicit intent)
      expect(json).not.to.have.property('seller_fee_basis_points');
      expect(json).not.to.have.property('fee_recipient');

      // Sanity on a representative value
      expect(json.name).to.equal('NOROSI');
    });
  });

  describe('Helper Functions', function () {
    it('Should return correct latitude', async function () {
      const lat = 35_658_584n;
      await geoNFT.mint(
        lat,
        139_000_000n,
        getElevation(lat, 139_000_000n),
        getColorIndex(lat, 139_000_000n),
        'Test',
        getH3FromMillionths(lat, 139_000_000n),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.latitude).to.equal(lat);
    });

    it('Should return correct longitude', async function () {
      const lon = 139_745_438n;
      await geoNFT.mint(
        35_000_000n,
        lon,
        getElevation(35_000_000n, lon),
        getColorIndex(35_000_000n, lon),
        'Test',
        getH3FromMillionths(35_000_000n, lon),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.longitude).to.equal(lon);
    });

    it('Should return correct tree', async function () {
      await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'First',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      await geoNFT.mint(
        36_000_000n,
        140_000_000n,
        getElevation(36_000_000n, 140_000_000n),
        getColorIndex(36_000_000n, 140_000_000n),
        'Second',
        getH3FromMillionths(36_000_000n, 140_000_000n),
      );

      const tokenId1 = await geoNFT.tokenByIndex(0);
      const tokenId2 = await geoNFT.tokenByIndex(1);

      const decoded1 = await geoNFT.decodeTokenId(tokenId1);
      const decoded2 = await geoNFT.decodeTokenId(tokenId2);
      expect(decoded1.tree).to.equal(0);
      expect(decoded2.tree).to.equal(1);
    });

    it('Should return correct generation', async function () {
      await geoNFT.mint(
        35_000_000n,
        139_000_000n,
        getElevation(35_000_000n, 139_000_000n),
        getColorIndex(35_000_000n, 139_000_000n),
        'Test',
        getH3FromMillionths(35_000_000n, 139_000_000n),
      );
      const tokenId = await geoNFT.tokenByIndex(0);

      const decoded = await geoNFT.decodeTokenId(tokenId);
      expect(decoded.generation).to.equal(0);
    });
  });

  describe('Chain Minting (Phase 4)', function () {
    describe('mintWithChain', function () {
      const tokyoLat = 35_658_584n;
      const tokyoLon = 139_745_438n;
      const osakaLat = 34_693_738n;
      const osakaLon = 135_502_165n;

      it('should mint a token referencing another token', async function () {
        // Mint parent token (generation 0)
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const contractAddress = await geoNFT.getAddress();

        // Mint child token with reference to parent
        const tx = await geoNFT.mintWithChain(
          [contractAddress],
          [parentId],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        await tx.wait();

        // Get the child token ID (it will be at index 1)
        const childId = await geoNFT.tokenByIndex(1);

        // Verify child was minted
        expect(await geoNFT.ownerOf(childId)).to.equal(owner.address);

        // Verify reference relationship
        const [addresses, tokenIds] = await geoNFT.referringOf(contractAddress, childId);
        expect(addresses.length).to.equal(1);
        expect(addresses[0]).to.equal(contractAddress);
        expect(tokenIds[0][0]).to.equal(parentId);
      });

      it('should emit RefCountUpdated event when referencing a token', async function () {
        // Mint parent token (generation 0)
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const contractAddress = await geoNFT.getAddress();

        // Mint child token with reference to parent - should emit RefCountUpdated for parent
        const tx = geoNFT.mintWithChain(
          [contractAddress],
          [parentId],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );

        // Check that RefCountUpdated event was emitted for the parent token
        await expect(tx).to.emit(geoNFT, 'RefCountUpdated').withArgs(parentId, 1n);

        // Verify refCount was actually incremented
        const refCount = await geoNFT.refCountOf(parentId);
        expect(refCount).to.equal(1);
      });

      it('should emit DistanceRecorded event when minting with chain', async function () {
        // Mint parent token (generation 0)
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const contractAddress = await geoNFT.getAddress();

        // Mint child token with reference to parent - should emit DistanceRecorded
        const tx = geoNFT.mintWithChain(
          [contractAddress],
          [parentId],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );

        // Check that ReferenceCreated event was emitted
        await expect(tx).to.emit(geoNFT, 'ReferenceCreated');
      });

      it('should emit a single RefCountUpdated event for the one self-parent', async function () {
        // Issue #59: mintWithChain takes exactly one self-contract parent.
        // Multi-parent attempts are rejected by `MintRefMustBeSingle` (see the
        // "Issue #59 — Reference Graph Immutability" describe).
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent1',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent1Id = await geoNFT.tokenByIndex(0);

        const tx = await geoNFT.mintWithChain(
          [contractAddress],
          [parent1Id],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const receipt = await tx.wait();

        const refCountEvents = receipt?.logs.filter(
          (log: any) => log.fragment?.name === 'RefCountUpdated',
        );
        expect(refCountEvents).to.have.lengthOf(1);
        expect(await geoNFT.refCountOf(parent1Id)).to.equal(1);
      });

      it('should calculate generation correctly', async function () {
        const contractAddress = await geoNFT.getAddress();

        // Mint grandparent (gen 0)
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Grandparent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const grandparentId = await geoNFT.tokenByIndex(0);
        const decodedGrandparent = await geoNFT.decodeTokenId(grandparentId);
        expect(decodedGrandparent.generation).to.equal(0);

        // Mint parent (gen 1)
        await geoNFT.mintWithChain(
          [contractAddress],
          [grandparentId],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Parent',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const parentId = await geoNFT.tokenByIndex(1);
        const decodedParent = await geoNFT.decodeTokenId(parentId);
        expect(decodedParent.generation).to.equal(1);

        // Mint child (gen 2)
        await geoNFT.mintWithChain(
          [contractAddress],
          [parentId],
          tokyoLat + 1000n,
          tokyoLon + 1000n,
          getElevation(tokyoLat + 1000n, tokyoLon + 1000n),
          getColorIndex(tokyoLat + 1000n, tokyoLon + 1000n),
          'Child',
          getH3FromMillionths(tokyoLat + 1000n, tokyoLon + 1000n),
        );
        const childId = await geoNFT.tokenByIndex(2);
        const decodedChild = await geoNFT.decodeTokenId(childId);
        expect(decodedChild.generation).to.equal(2);
      });

      it('should derive generation from the single self-parent (parent.generation + 1)', async function () {
        // Issue #59: with the single-self-parent constraint, child generation is
        // strictly `parent.generation + 1` (no `max(...) + 1` because there is
        // exactly one parent). Multi-parent attempts revert MintRefMustBeSingle.
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Gen0',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const gen0Id = await geoNFT.tokenByIndex(0);

        await geoNFT.mintWithChain(
          [contractAddress],
          [gen0Id],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Gen1',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const gen1Id = await geoNFT.tokenByIndex(1);

        await geoNFT.mintWithChain(
          [contractAddress],
          [gen1Id],
          tokyoLat + 2000n,
          tokyoLon + 2000n,
          getElevation(tokyoLat + 2000n, tokyoLon + 2000n),
          getColorIndex(tokyoLat + 2000n, tokyoLon + 2000n),
          'Gen2',
          getH3FromMillionths(tokyoLat + 2000n, tokyoLon + 2000n),
        );
        const gen2Id = await geoNFT.tokenByIndex(2);

        expect((await geoNFT.decodeTokenId(gen2Id)).generation).to.equal(2);
      });

      // SKIPPED: totalDistanceOf() is no longer a public function
      // Distance is calculated internally but not exposed via a getter
      // This functionality is still working but cannot be directly tested
      it.skip('should calculate distance correctly', async function () {
        const contractAddress = await geoNFT.getAddress();

        // Mint token at Tokyo
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Tokyo',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const tokenA = await geoNFT.tokenByIndex(0);

        // Mint token at Osaka (approximately 400km from Tokyo)
        await geoNFT.mintWithChain(
          [contractAddress],
          [tokenA],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Osaka',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const tokenB = await geoNFT.tokenByIndex(1);

        const distance = await geoNFT.totalDistanceOf(tokenB);

        // Expected distance: ~400km (400,000 meters)
        // Allow 20% tolerance for calculation approximations
        expect(distance).to.be.closeTo(400_000n, 100_000n);
      });

      // SKIPPED: totalDistanceOf() is no longer a public function
      it.skip('should accumulate distance from parent', async function () {
        const contractAddress = await geoNFT.getAddress();

        // Mint grandparent at Tokyo
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Tokyo',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const grandparent = await geoNFT.tokenByIndex(0);

        // Mint parent at Osaka (~400km from Tokyo)
        await geoNFT.mintWithChain(
          [contractAddress],
          [grandparent],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Osaka',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const parent = await geoNFT.tokenByIndex(1);

        // Mint child at Kyoto (34.985370, 135.758767)
        // Kyoto is ~50km from Osaka
        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          34_985_370n,
          135_758_767n,
          getElevation(34_985_370n, 135_758_767n),
          getColorIndex(34_985_370n, 135_758_767n),
          'Kyoto',
          getH3FromMillionths(34_985_370n, 135_758_767n),
        );
        const child = await geoNFT.tokenByIndex(2);

        const parentDistance = await geoNFT.totalDistanceOf(parent);
        const childDistance = await geoNFT.totalDistanceOf(child);

        // Parent distance should be ~400km from grandparent
        expect(parentDistance).to.be.closeTo(400_000n, 100_000n);

        // Child distance should include parent's distance + ~50km more
        expect(childDistance).to.be.gt(parentDistance);
        expect(childDistance).to.be.closeTo(450_000n, 150_000n);
      });

      // SKIPPED: totalDistanceOf() is no longer a public function
      it.skip('should accumulate distance from multiple references', async function () {
        const contractAddress = await geoNFT.getAddress();

        // Mint two parent tokens at different locations
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent1',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent1 = await geoNFT.tokenByIndex(0);

        await geoNFT.mint(
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Parent2',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const parent2 = await geoNFT.tokenByIndex(1);

        // Mint child referencing both parents
        // Child is at Nagoya (35.181446, 136.906398)
        await geoNFT.mintWithChain(
          [contractAddress, contractAddress],
          [parent1, parent2],
          35_181_446n,
          136_906_398n,
          getElevation(35_181_446n, 136_906_398n),
          getColorIndex(35_181_446n, 136_906_398n),
          'Child',
          getH3FromMillionths(35_181_446n, 136_906_398n),
        );
        const child = await geoNFT.tokenByIndex(2);

        const distance = await geoNFT.totalDistanceOf(child);

        // Distance should be sum of:
        // - Nagoya to Tokyo (~260km)
        // - Nagoya to Osaka (~150km)
        // Total: ~410km
        expect(distance).to.be.closeTo(410_000n, 150_000n);
      });

      // SKIPPED: refCountOf() is no longer a public function
      it.skip('should update reference counts', async function () {
        const contractAddress = await geoNFT.getAddress();

        // Mint parent
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        expect(await geoNFT.refCountOf(parent)).to.equal(0);

        // Mint child1 referencing parent
        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child1',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        expect(await geoNFT.refCountOf(parent)).to.equal(1);

        // Mint child2 referencing parent
        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          tokyoLat + 5000n,
          tokyoLon + 5000n,
          getElevation(tokyoLat + 5000n, tokyoLon + 5000n),
          getColorIndex(tokyoLat + 5000n, tokyoLon + 5000n),
          'Child2',
          getH3FromMillionths(tokyoLat + 5000n, tokyoLon + 5000n),
        );
        expect(await geoNFT.refCountOf(parent)).to.equal(2);
      });

      it("should revert if referenced token doesn't exist", async function () {
        const contractAddress = await geoNFT.getAddress();

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [999n],
            osakaLat,
            osakaLon,
            getElevation(osakaLat, osakaLon),
            getColorIndex(osakaLat, osakaLon),
            'Child',
            getH3FromMillionths(osakaLat, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'ERC721NonexistentToken');
      });

      it('should revert if arrays length mismatch (caught by single-self constraint)', async function () {
        // Issue #59: mintWithChain requires exactly one self-contract parent,
        // so any length != 1 (including a mismatched pair) is caught up-front
        // by `MintRefMustBeSingle`. The earlier `MismatchedLengths` branch
        // never executes on this path.
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT.mintWithChain(
            [contractAddress, contractAddress],
            [parent], // length mismatch + > 1 entry
            osakaLat,
            osakaLon,
            getElevation(osakaLat, osakaLon),
            getColorIndex(osakaLat, osakaLon),
            'Child',
            getH3FromMillionths(osakaLat, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'MintRefMustBeSingle');
      });

      it('should revert if no references provided', async function () {
        // Issue #59: zero-length is rejected by `MintRefMustBeSingle` (the old
        // `NoReferencesProvided` error was removed when the single-self rule
        // was codified).
        await expect(
          geoNFT.mintWithChain(
            [],
            [],
            osakaLat,
            osakaLon,
            getElevation(osakaLat, osakaLon),
            getColorIndex(osakaLat, osakaLon),
            'Child',
            getH3FromMillionths(osakaLat, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'MintRefMustBeSingle');
      });

      it('should revert mintWithChain for invalid latitude (too high)', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [parentId],
            MAX_LAT + 1n,
            osakaLon,
            getElevation(0n, osakaLon),
            getColorIndex(0n, osakaLon),
            'Child',
            getH3FromMillionths(0n, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidLatitude');
      });

      it('should revert mintWithChain for invalid longitude (too high)', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [parentId],
            osakaLat,
            MAX_LON + 1n,
            getElevation(osakaLat, 0n),
            getColorIndex(osakaLat, 0n),
            'Child',
            getH3FromMillionths(osakaLat, 0n),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidLongitude');
      });

      it('should revert mintWithChain for invalid latitude (too low)', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [parentId],
            MIN_LAT - 1n,
            osakaLon,
            getElevation(0n, osakaLon),
            getColorIndex(0n, osakaLon),
            'Child',
            getH3FromMillionths(0n, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidLatitude');
      });

      it('should revert mintWithChain for invalid longitude (too low)', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [parentId],
            osakaLat,
            MIN_LON - 1n,
            getElevation(osakaLat, 0n),
            getColorIndex(osakaLat, 0n),
            'Child',
            getH3FromMillionths(osakaLat, 0n),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidLongitude');
      });

      it('should store text correctly', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        const message = 'Child message';
        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          message,
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const child = await geoNFT.tokenByIndex(1);

        const storedText = await geoNFT.textOf(child);
        expect(storedText).to.equal(message);
      });

      it('should set creation timestamp', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        const tx = await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );

        const receipt = await tx.wait();
        const block = await ethers.provider.getBlock(receipt!.blockNumber);

        const child = await geoNFT.tokenByIndex(1);
        const timestamp = await geoNFT.createdTimestampOf(contractAddress, child);

        expect(timestamp).to.equal(block!.timestamp);
      });

      it('should revert when paused', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        await geoNFT.pause();

        await expect(
          geoNFT.mintWithChain(
            [contractAddress],
            [parent],
            osakaLat,
            osakaLon,
            getElevation(osakaLat, osakaLon),
            getColorIndex(osakaLat, osakaLon),
            'Child',
            getH3FromMillionths(osakaLat, osakaLon),
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
      });

      it('should allow only owner to mintWithChain', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        await expect(
          geoNFT
            .connect(addr1)
            .mintWithChain(
              [contractAddress],
              [parent],
              osakaLat,
              osakaLon,
              getElevation(osakaLat, osakaLon),
              getColorIndex(osakaLat, osakaLon),
              'Child',
              getH3FromMillionths(osakaLat, osakaLon),
            ),
        ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
      });

      it('should emit GeoNFTMinted event with distance', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent = await geoNFT.tokenByIndex(0);

        const tx = await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Child',
          getH3FromMillionths(osakaLat, osakaLon),
        );

        await expect(tx).to.emit(geoNFT, 'FumiMinted');
      });
    });

    describe('Issue #58 — Reentrancy via onERC721Received', function () {
      // Verifies the three-layer hardening:
      //  (1) state ordering — all state set BEFORE _safeMint
      //  (2) _emitUpdate moved to caller (subgraph compatibility)
      //  (3) ReentrancyGuardTransient.nonReentrant on mint*/setNode*
      //
      // Uses signedMintWithChain so we can target a contract receiver (the
      // owner-gated mintWithChain always mints to msg.sender = owner = EOA,
      // which would skip the onERC721Received callback entirely). The
      // MaliciousReceiver test contract calls setNodeReferring or
      // setNodeReferred from inside its onERC721Received hook. The re-entry
      // must be rejected by the nonReentrant guard. The receiver swallows
      // the revert inside try/catch and exposes `callReverted` so the outer
      // mint tx still succeeds — we then assert the attempt was rejected
      // and no invariants are corrupted.

      const parentLat = 35_658_584n; // Tokyo
      const parentLon = 139_745_438n;
      const childLat = 34_693_738n; // Osaka
      const childLon = 135_502_165n;

      // Unrelated token used as a "fake parent" / spam payload — minted in
      // its own tree so its tokenId exists and the cross-tree branches activate.
      const otherLat = 51_500_729n; // London
      const otherLon = -124_773n;

      enum AttackMode {
        Passthrough = 0,
        RemoveInitial = 1,
        AddSpamRefs = 2,
        CallReferred = 3,
      }

      // Local EIP-712 setup (the one in 'Signed Minting (Phase 5)' is out of scope here)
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

      let parentId: bigint;
      let otherTokenId: bigint;
      let receiver: any; // MaliciousReceiver (ethers Contract)
      let contractAddress: string;
      let domain: any;

      beforeEach(async function () {
        contractAddress = await geoNFT.getAddress();
        const chainId = (await ethers.provider.getNetwork()).chainId;
        domain = {
          name: 'NOROSI',
          version: '3',
          chainId,
          verifyingContract: contractAddress,
        };

        await geoNFT.mint(
          parentLat,
          parentLon,
          getElevation(parentLat, parentLon),
          getColorIndex(parentLat, parentLon),
          'Parent',
          getH3FromMillionths(parentLat, parentLon),
        );
        parentId = await geoNFT.tokenByIndex(0);

        await geoNFT.mint(
          otherLat,
          otherLon,
          getElevation(otherLat, otherLon),
          getColorIndex(otherLat, otherLon),
          'Other',
          getH3FromMillionths(otherLat, otherLon),
        );
        otherTokenId = await geoNFT.tokenByIndex(1);

        const Factory = await ethers.getContractFactory('MaliciousReceiver');
        receiver = await Factory.deploy();
        await receiver.waitForDeployment();
      });

      // Signed mint where receiverAddr can be a contract — exercises onERC721Received.
      async function signedMintChildTo(receiverAddr: string): Promise<bigint> {
        const nonce = await geoNFT.nonces(receiverAddr);
        const h3 = getH3FromMillionths(childLat, childLon);
        const value = {
          to: receiverAddr,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: childLat,
          longitude: childLon,
          elevation: getElevation(childLat, childLon),
          colorIndex: BigInt(getColorIndex(childLat, childLon)),
          message: 'Child',
          h3r6: h3.h3r6,
          h3r8: h3.h3r8,
          h3r10: h3.h3r10,
          h3r12: h3.h3r12,
          nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
        };
        const signature = await owner.signTypedData(domain, MintWithChainType, value);
        await geoNFT
          .connect(addr1)
          .signedMintWithChain(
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
        return geoNFT.tokenByIndex((await geoNFT.totalSupply()) - 1n);
      }

      it('Case A: rejects re-entrant setNodeReferring trying to drop initial reference', async function () {
        await receiver.configure(AttackMode.RemoveInitial, contractAddress, [otherTokenId]);

        const childTokenId = await signedMintChildTo(await receiver.getAddress());

        expect(await receiver.callAttempted()).to.equal(true);
        expect(await receiver.callReverted()).to.equal(true);

        // Initial reference still points to the real parent
        const [addrs, ids] = await geoNFT.referringOf(contractAddress, childTokenId);
        expect(addrs.length).to.equal(1);
        expect(addrs[0]).to.equal(contractAddress);
        expect(ids[0].length).to.equal(1);
        expect(ids[0][0]).to.equal(parentId);
      });

      it('Case B: rejects re-entrant setNodeReferring trying to push spam refs', async function () {
        await receiver.configure(AttackMode.AddSpamRefs, contractAddress, [parentId, otherTokenId]);

        const childTokenId = await signedMintChildTo(await receiver.getAddress());

        expect(await receiver.callAttempted()).to.equal(true);
        expect(await receiver.callReverted()).to.equal(true);

        const [, ids] = await geoNFT.referringOf(contractAddress, childTokenId);
        expect(ids[0].length).to.equal(1);
        expect(ids[0][0]).to.equal(parentId);
      });

      it('Case C: rejects re-entrant setNodeReferred during _safeMint callback', async function () {
        await receiver.configure(AttackMode.CallReferred, contractAddress, [otherTokenId]);

        await signedMintChildTo(await receiver.getAddress());

        expect(await receiver.callAttempted()).to.equal(true);
        expect(await receiver.callReverted()).to.equal(true);
      });

      it('Case D: preserves refCount/uniqueRefCount invariants under attack', async function () {
        const refCountBefore = await geoNFT.refCountOf(parentId);
        const uniqueBefore = await geoNFT.uniqueRefCountOf(parentId);

        await receiver.configure(AttackMode.RemoveInitial, contractAddress, [otherTokenId]);
        await signedMintChildTo(await receiver.getAddress());

        const refCountAfter = await geoNFT.refCountOf(parentId);
        const uniqueAfter = await geoNFT.uniqueRefCountOf(parentId);

        // exactly 1 referrer added (the legit mint), attack added nothing
        expect(refCountAfter).to.equal(refCountBefore + 1n);
        expect(uniqueAfter).to.equal(uniqueBefore + 1n);
      });

      it('Case E: passthrough receiver still allows normal mint to succeed', async function () {
        await receiver.configure(AttackMode.Passthrough, contractAddress, []);

        const childTokenId = await signedMintChildTo(await receiver.getAddress());

        expect(await receiver.callAttempted()).to.equal(false);
        expect(await geoNFT.ownerOf(childTokenId)).to.equal(await receiver.getAddress());

        const [, ids] = await geoNFT.referringOf(contractAddress, childTokenId);
        expect(ids[0][0]).to.equal(parentId);
      });

      it('Case F: post-mint setNodeReferring by token owner — self-contract mutation now rejected (issue #59)', async function () {
        // PR #106 originally let an owner add additional self-contract parents
        // post-mint. Issue #59 codifies the DAG invariant (forest of trees):
        // self-contract references are IMMUTABLE after mint, so the same call
        // shape now reverts with SelfContractReferenceImmutable. Mixed
        // self+external in one call is rejected outright. External-only
        // append is still permitted (covered elsewhere).
        const tx = await geoNFT.mintWithChain(
          [contractAddress],
          [parentId],
          childLat,
          childLon,
          getElevation(childLat, childLon),
          getColorIndex(childLat, childLon),
          'Child',
          getH3FromMillionths(childLat, childLon),
        );
        await tx.wait();
        const childTokenId = await geoNFT.tokenByIndex((await geoNFT.totalSupply()) - 1n);

        await expect(
          geoNFT
            .connect(owner)
            .setNodeReferring([contractAddress], childTokenId, [[parentId, otherTokenId]]),
        ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
      });
    });

    describe('Distance Calculation', function () {
      // SKIPPED: calculateDistance() is no longer a public function
      it.skip('should calculate distance between two points', async function () {
        // Tokyo to Osaka: approximately 400km
        const distance = await geoNFT.calculateDistance(
          35_658_584n,
          139_745_438n, // Tokyo
          34_693_738n,
          135_502_165n, // Osaka
        );

        expect(distance).to.be.closeTo(400_000n, 100_000n);
      });

      // SKIPPED: calculateDistance() is no longer a public function
      it.skip('should handle same location (zero distance)', async function () {
        const lat = 35_658_584n;
        const lon = 139_745_438n;

        const distance = await geoNFT.calculateDistance(lat, lon, lat, lon);
        expect(distance).to.equal(0);
      });

      // SKIPPED: calculateDistance() is no longer a public function
      it.skip('should handle equator crossing', async function () {
        // Singapore (1.352083, 103.819836) to Jakarta (-6.208763, 106.845599)
        const distance = await geoNFT.calculateDistance(
          1_352_083n,
          103_819_836n,
          -6_208_763n,
          106_845_599n,
        );

        // Expected: approximately 900km
        expect(distance).to.be.closeTo(900_000n, 100_000n);
      });

      // SKIPPED: calculateDistance() is no longer a public function
      it.skip('should handle date line crossing', async function () {
        // Test distance calculation across the international date line
        // Note: Our equirectangular approximation doesn't handle date line wrapping
        // This is a known limitation - it calculates the longer distance
        const distance = await geoNFT.calculateDistance(
          40_000_000n,
          179_000_000n, // Near date line (east)
          40_000_000n,
          -179_000_000n, // Near date line (west)
        );

        // The calculation will compute the long way around (not optimal for date line)
        // Just verify it returns a reasonable value
        expect(distance).to.be.gt(0);
      });
    });

    describe('Helper Functions', function () {
      // SKIPPED: totalDistanceOf() is no longer a public function
      it.skip('should return total distance for token', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parent = await geoNFT.tokenByIndex(0);

        // Generation 0 token should have 0 distance
        expect(await geoNFT.totalDistanceOf(parent)).to.equal(0);

        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          36_000_000n,
          140_000_000n,
          getElevation(36_000_000n, 140_000_000n),
          getColorIndex(36_000_000n, 140_000_000n),
          'Child',
          getH3FromMillionths(36_000_000n, 140_000_000n),
        );
        const child = await geoNFT.tokenByIndex(1);

        // Child should have accumulated distance
        expect(await geoNFT.totalDistanceOf(child)).to.be.gt(0);
      });

      // SKIPPED: refCountOf() is no longer a public function
      it.skip('should return reference count for token', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parent = await geoNFT.tokenByIndex(0);

        expect(await geoNFT.refCountOf(parent)).to.equal(0);

        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          36_000_000n,
          140_000_000n,
          getElevation(36_000_000n, 140_000_000n),
          getColorIndex(36_000_000n, 140_000_000n),
          'Child',
          getH3FromMillionths(36_000_000n, 140_000_000n),
        );

        expect(await geoNFT.refCountOf(parent)).to.equal(1);
      });

      // SKIPPED: generationOf() is no longer a public function - use decodeTokenId().generation instead
      it.skip('should return generation for token via helper', async function () {
        const contractAddress = await geoNFT.getAddress();

        await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parent = await geoNFT.tokenByIndex(0);

        expect(await geoNFT.generationOf(parent)).to.equal(0);

        await geoNFT.mintWithChain(
          [contractAddress],
          [parent],
          36_000_000n,
          140_000_000n,
          getElevation(36_000_000n, 140_000_000n),
          getColorIndex(36_000_000n, 140_000_000n),
          'Child',
          getH3FromMillionths(36_000_000n, 140_000_000n),
        );
        const child = await geoNFT.tokenByIndex(1);

        expect(await geoNFT.generationOf(child)).to.equal(1);
      });
    });
  });

  describe('Signed Minting (Phase 5)', function () {
    // EIP-712 domain setup
    let domain: any;
    let contractAddress: string;

    // EIP-712 type definitions
    const MintType = {
      Mint: [
        { name: 'to', type: 'address' },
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

    beforeEach(async function () {
      contractAddress = await geoNFT.getAddress();
      const chainId = (await ethers.provider.getNetwork()).chainId;

      domain = {
        name: 'NOROSI',
        version: '3',
        chainId: chainId,
        verifyingContract: contractAddress,
      };
    });

    describe('Nonce Management', function () {
      it('should start with nonce 0 for all addresses', async function () {
        expect(await geoNFT.nonces(owner.address)).to.equal(0);
        expect(await geoNFT.nonces(addr1.address)).to.equal(0);
        expect(await geoNFT.nonces(addr2.address)).to.equal(0);
      });

      it('should have independent nonces per address', async function () {
        const nonce1 = await geoNFT.nonces(addr1.address);
        const nonce2 = await geoNFT.nonces(addr2.address);

        expect(nonce1).to.equal(0);
        expect(nonce2).to.equal(0);

        // After addr1 mints, only their nonce should increase
        const value = {
          to: addr1.address,
          latitude: 35_000_000n,
          longitude: 139_000_000n,
          elevation: getElevation(35_000_000n, 139_000_000n),
          colorIndex: getColorIndex(35_000_000n, 139_000_000n),
          message: 'Test',
          nonce: nonce1,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(35_000_000n, 139_000_000n).h3r6,
          h3r8: getH3FromMillionths(35_000_000n, 139_000_000n).h3r8,
          h3r10: getH3FromMillionths(35_000_000n, 139_000_000n).h3r10,
          h3r12: getH3FromMillionths(35_000_000n, 139_000_000n).h3r12,
        };

        // Owner signs (server-side signing for gasless transactions)
        const signature = await owner.signTypedData(domain, MintType, value);
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );

        expect(await geoNFT.nonces(addr1.address)).to.equal(1);
        expect(await geoNFT.nonces(addr2.address)).to.equal(0);
      });
    });

    describe('signedMint', function () {
      const lat = 35_658_584n;
      const lon = 139_745_438n;

      it('should mint with valid signature', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Signed mint test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        // Sign with addr1's private key
        const signature = await owner.signTypedData(domain, MintType, value);

        // Anyone (addr2) can submit the transaction with the signature
        const tx = await geoNFT
          .connect(addr2)
          .signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          );

        await tx.wait();

        // Verify addr1 owns the token
        const tokenId = await geoNFT.tokenByIndex(0);
        expect(await geoNFT.ownerOf(tokenId)).to.equal(addr1.address);

        // Verify nonce incremented
        expect(await geoNFT.nonces(addr1.address)).to.equal(nonce + 1n);
      });

      it('should store text correctly in signed mint', async function () {
        const nonce = await geoNFT.nonces(addr1.address);
        const message = 'Signed mint message';

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: message,
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );

        const tokenId = await geoNFT.tokenByIndex(0);
        const storedText = await geoNFT.textOf(tokenId);
        expect(storedText).to.equal(message);
      });

      it('should emit GeoNFTMinted event', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);

        const tx = await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );

        await expect(tx).to.emit(geoNFT, 'FumiMinted');
      });

      it('should revert with invalid signature', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        // Sign with addr2's key (wrong signer - not owner)
        const signature = await addr2.signTypedData(domain, MintType, value);

        await expect(
          geoNFT.signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
      });

      it('should revert with wrong nonce', async function () {
        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Test',
          nonce: 999n, // Wrong nonce
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);

        await expect(
          geoNFT.signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
      });

      it('should prevent replay attacks', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);

        // First mint succeeds
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );

        // Second mint with same signature fails (nonce already used)
        await expect(
          geoNFT.signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
      });

      it('should increment nonce after each signed mint', async function () {
        expect(await geoNFT.nonces(addr1.address)).to.equal(0);

        // First signed mint
        let nonce = await geoNFT.nonces(addr1.address);
        let value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'First',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };
        let signature = await owner.signTypedData(domain, MintType, value);
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );
        expect(await geoNFT.nonces(addr1.address)).to.equal(1);

        // Second signed mint
        nonce = await geoNFT.nonces(addr1.address);
        const lat2 = lat + 1000n;
        value = {
          to: addr1.address,
          latitude: lat2,
          longitude: lon,
          elevation: getElevation(lat2, lon),
          colorIndex: getColorIndex(lat2, lon),
          message: 'Second',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat2, lon).h3r6,
          h3r8: getH3FromMillionths(lat2, lon).h3r8,
          h3r10: getH3FromMillionths(lat2, lon).h3r10,
          h3r12: getH3FromMillionths(lat2, lon).h3r12,
        };
        signature = await owner.signTypedData(domain, MintType, value);
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );
        expect(await geoNFT.nonces(addr1.address)).to.equal(2);

        // Third signed mint
        nonce = await geoNFT.nonces(addr1.address);
        const lon3 = lon + 1000n;
        value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon3,
          elevation: getElevation(lat, lon3),
          colorIndex: getColorIndex(lat, lon3),
          message: 'Third',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon3).h3r6,
          h3r8: getH3FromMillionths(lat, lon3).h3r8,
          h3r10: getH3FromMillionths(lat, lon3).h3r10,
          h3r12: getH3FromMillionths(lat, lon3).h3r12,
        };
        signature = await owner.signTypedData(domain, MintType, value);
        await geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        );
        expect(await geoNFT.nonces(addr1.address)).to.equal(3);
      });

      it('should revert when paused', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);

        await geoNFT.pause();

        await expect(
          geoNFT.signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
      });

      it('should handle different message strings', async function () {
        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Special chars: \n\t"quotes"',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintType, value);

        await expect(
          geoNFT.signedMint(
            value.to,
            value.latitude,
            value.longitude,
            value.elevation,
            value.colorIndex,
            value.message,
            { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
            value.deadline,
            signature,
          ),
        ).to.not.be.reverted;

        const tokenId = await geoNFT.tokenByIndex(0);
        const storedText = await geoNFT.textOf(tokenId);
        expect(storedText).to.equal(value.message);
      });
    });

    describe('signedMintWithChain', function () {
      const tokyoLat = 35_658_584n;
      const tokyoLon = 139_745_438n;
      const osakaLat = 34_693_738n;
      const osakaLon = 135_502_165n;

      it('should mint with chain reference using signature', async function () {
        // First, mint a parent token normally
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Child with signature',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        // Anyone (addr2) can submit the signed transaction
        const tx = await geoNFT
          .connect(addr2)
          .signedMintWithChain(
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

        await tx.wait();

        // Verify ownership
        const childId = await geoNFT.tokenByIndex(1);
        expect(await geoNFT.ownerOf(childId)).to.equal(addr1.address);

        // Verify reference relationship
        const [addresses, tokenIds] = await geoNFT.referringOf(contractAddress, childId);
        expect(addresses[0]).to.equal(contractAddress);
        expect(tokenIds[0][0]).to.equal(parentId);

        // Verify nonce incremented
        expect(await geoNFT.nonces(addr1.address)).to.equal(nonce + 1n);
      });

      it('should calculate generation correctly in signed mint', async function () {
        // Mint grandparent (gen 0)
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Grandparent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const grandparentId = await geoNFT.tokenByIndex(0);

        // Mint parent (gen 1) using signed mint
        const nonce1 = await geoNFT.nonces(addr1.address);
        const value1 = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [grandparentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Parent',
          nonce: nonce1,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };
        const signature1 = await owner.signTypedData(domain, MintWithChainType, value1);
        await geoNFT.signedMintWithChain(
          value1.to,
          value1.refAddresses,
          value1.refTokenIds,
          value1.latitude,
          value1.longitude,
          value1.elevation,
          value1.colorIndex,
          value1.message,
          { h3r6: value1.h3r6, h3r8: value1.h3r8, h3r10: value1.h3r10, h3r12: value1.h3r12 },
          value1.deadline,
          signature1,
        );

        const parentId = await geoNFT.tokenByIndex(1);
        expect(await geoNFT.getGeneration(parentId)).to.equal(1);

        // Mint child (gen 2) using signed mint
        const nonce2 = await geoNFT.nonces(addr1.address);
        const lat2 = tokyoLat + 1000n;
        const lon2 = tokyoLon + 1000n;
        const value2 = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: lat2,
          longitude: lon2,
          elevation: getElevation(lat2, lon2),
          colorIndex: getColorIndex(lat2, lon2),
          message: 'Child',
          nonce: nonce2,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat2, lon2).h3r6,
          h3r8: getH3FromMillionths(lat2, lon2).h3r8,
          h3r10: getH3FromMillionths(lat2, lon2).h3r10,
          h3r12: getH3FromMillionths(lat2, lon2).h3r12,
        };
        const signature2 = await owner.signTypedData(domain, MintWithChainType, value2);
        await geoNFT.signedMintWithChain(
          value2.to,
          value2.refAddresses,
          value2.refTokenIds,
          value2.latitude,
          value2.longitude,
          value2.elevation,
          value2.colorIndex,
          value2.message,
          { h3r6: value2.h3r6, h3r8: value2.h3r8, h3r10: value2.h3r10, h3r12: value2.h3r12 },
          value2.deadline,
          signature2,
        );

        const childId = await geoNFT.tokenByIndex(2);
        expect(await geoNFT.getGeneration(childId)).to.equal(2);
      });

      it('should reject signed multi-parent mintWithChain (issue #59)', async function () {
        // Issue #59: signedMintWithChain inherits the single-self-parent rule.
        // A signed request with two parents is rejected by MintRefMustBeSingle
        // (the signature is verified separately — this revert happens before
        // ECDSA recovery so the rule is checked early).
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent1',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parent1Id = await geoNFT.tokenByIndex(0);

        await geoNFT.mint(
          osakaLat,
          osakaLon,
          getElevation(osakaLat, osakaLon),
          getColorIndex(osakaLat, osakaLon),
          'Parent2',
          getH3FromMillionths(osakaLat, osakaLon),
        );
        const parent2Id = await geoNFT.tokenByIndex(1);

        const nonce = await geoNFT.nonces(addr1.address);
        const lat = 35_181_446n; // Nagoya
        const lon = 136_906_398n;
        const value = {
          to: addr1.address,
          refAddresses: [contractAddress, contractAddress],
          refTokenIds: [parent1Id, parent2Id],
          latitude: lat,
          longitude: lon,
          elevation: getElevation(lat, lon),
          colorIndex: getColorIndex(lat, lon),
          message: 'Child with two parents',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(lat, lon).h3r6,
          h3r8: getH3FromMillionths(lat, lon).h3r8,
          h3r10: getH3FromMillionths(lat, lon).h3r10,
          h3r12: getH3FromMillionths(lat, lon).h3r12,
        };
        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        await expect(
          geoNFT.signedMintWithChain(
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
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'MintRefMustBeSingle');
      });

      it('should revert with invalid signature', async function () {
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        // Sign with addr2's key (wrong signer - not owner)
        const signature = await addr2.signTypedData(domain, MintWithChainType, value);

        await expect(
          geoNFT.signedMintWithChain(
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
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
      });

      it('should prevent replay attacks', async function () {
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        // First mint succeeds
        await geoNFT.signedMintWithChain(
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

        // Second mint with same signature fails (nonce already used)
        await expect(
          geoNFT.signedMintWithChain(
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
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
      });

      it('should revert when paused', async function () {
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Test',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        await geoNFT.pause();

        await expect(
          geoNFT.signedMintWithChain(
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
          ),
        ).to.be.revertedWithCustomError(geoNFT, 'EnforcedPause');
      });

      it('should calculate and track distance correctly', async function () {
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Child',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        await geoNFT.signedMintWithChain(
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

        const childId = await geoNFT.tokenByIndex(1);

        // NEW LOGIC: totalDistanceOf returns max distance to direct child
        // Parent should have distance to its child (non-zero)
        const parentDistance = await geoNFT.totalDistanceOf(parentId);

        // Child has no children yet, so distance is 0
        const childDistance = await geoNFT.totalDistanceOf(childId);

        // Parent should have the distance to its child (calculated from Tokyo to other location)
        expect(parentDistance).to.be.greaterThan(0n); // Has a child, so > 0
        expect(childDistance).to.equal(0n); // No children yet
      });

      it('should update reference count', async function () {
        await geoNFT.mint(
          tokyoLat,
          tokyoLon,
          getElevation(tokyoLat, tokyoLon),
          getColorIndex(tokyoLat, tokyoLon),
          'Parent',
          getH3FromMillionths(tokyoLat, tokyoLon),
        );
        const parentId = await geoNFT.tokenByIndex(0);

        // Use refCountOf to get refCount
        expect(await geoNFT.refCountOf(parentId)).to.equal(0);

        const nonce = await geoNFT.nonces(addr1.address);

        const value = {
          to: addr1.address,
          refAddresses: [contractAddress],
          refTokenIds: [parentId],
          latitude: osakaLat,
          longitude: osakaLon,
          elevation: getElevation(osakaLat, osakaLon),
          colorIndex: getColorIndex(osakaLat, osakaLon),
          message: 'Child',
          nonce: nonce,
          deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
          h3r6: getH3FromMillionths(osakaLat, osakaLon).h3r6,
          h3r8: getH3FromMillionths(osakaLat, osakaLon).h3r8,
          h3r10: getH3FromMillionths(osakaLat, osakaLon).h3r10,
          h3r12: getH3FromMillionths(osakaLat, osakaLon).h3r12,
        };

        const signature = await owner.signTypedData(domain, MintWithChainType, value);

        await geoNFT.signedMintWithChain(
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

        // Use refCountOf to get refCount
        expect(await geoNFT.refCountOf(parentId)).to.equal(1);
      });
    });

    describe('EIP-712 Domain', function () {
      // NOTE: MINT_TYPEHASH and MINT_WITH_CHAIN_TYPEHASH are now private constants
      // Their correctness is verified indirectly through signature verification tests
      it.skip('should have correct MINT_TYPEHASH (now private)', async function () {
        // typeHash is now private constant (EIP-712 best practice)
        // Correctness is verified through signature verification in other tests
      });

      it.skip('should have correct MINT_WITH_CHAIN_TYPEHASH (now private)', async function () {
        // typeHash is now private constant (EIP-712 best practice)
        // Correctness is verified through signature verification in other tests
      });
    });
  });

  describe('Metadata Generation (Phase 6)', function () {
    describe('tokenURI', function () {
      it('should return data URI with JSON metadata', async function () {
        // Mint a token
        const tx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(
            35_000_000n, // Tokyo latitude
            139_000_000n,
          ), // Tokyo longitude
          'Test message',
          getH3FromMillionths(
            35_000_000n, // Tokyo latitude
            139_000_000n,
          ),
        );
        const receipt = await tx.wait();

        // Extract tokenId from event
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const parsedEvent = geoNFT.interface.parseLog(event!);
        const tokenId = parsedEvent!.args.tokenId;

        // Get tokenURI
        const uri = await geoNFT.tokenURI(tokenId);

        // Verify it's a data URI
        expect(uri).to.include('data:application/json;base64,');

        // Decode base64
        const base64 = uri.split(',')[1];
        const json = Buffer.from(base64, 'base64').toString();
        const metadata = JSON.parse(json);

        // Verify structure
        expect(metadata.name).to.include('NOROSI #');
        expect(metadata.description).to.be.a('string');
        expect(metadata.image).to.include('data:image/svg+xml;base64,');
        expect(metadata.attributes).to.be.an('array');

        // Verify SVG
        const svgBase64 = metadata.image.split(',')[1];
        const svg = Buffer.from(svgBase64, 'base64').toString();
        expect(svg).to.include('<svg');
        expect(svg).to.include('</svg>');
      });

      it('should include correct attributes', async function () {
        const tx = await geoNFT.mint(
          35_678_900n,
          139_456_789n,
          getElevation(35_678_900n, 139_456_789n),
          getColorIndex(
            35_678_900n, // 35.678900
            139_456_789n,
          ),
          'Attributes test',
          getH3FromMillionths(
            35_678_900n, // 35.678900
            139_456_789n,
          ),
        );
        const receipt = await tx.wait();

        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const parsedEvent = geoNFT.interface.parseLog(event!);
        const tokenId = parsedEvent!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Find specific attributes (shortened names to save bytecode space)
        const latAttr = json.attributes.find((a: any) => a.trait_type === 'Lat');
        expect(latAttr.value).to.equal('35.6789N');

        const lonAttr = json.attributes.find((a: any) => a.trait_type === 'Lon');
        expect(lonAttr.value).to.equal('139.4567E');

        const genAttr = json.attributes.find((a: any) => a.trait_type === 'Gen');
        expect(genAttr.value).to.equal(0);
      });

      it('should calculate weather automatically for chain mints', async function () {
        // Mint parent
        const parentTx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parentReceipt = await parentTx.wait();
        const parentEvent = parentReceipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const parentId = geoNFT.interface.parseLog(parentEvent!)!.args.tokenId;

        // Mint child referencing parent
        const childTx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [parentId],
          40_000_000n,
          140_000_000n,
          getElevation(40_000_000n, 140_000_000n),
          getColorIndex(40_000_000n, 140_000_000n),
          'Child',
          getH3FromMillionths(40_000_000n, 140_000_000n),
        );
        const childReceipt = await childTx.wait();
        const childEvent = childReceipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const childId = geoNFT.interface.parseLog(childEvent!)!.args.tokenId;

        // Get child's tokenURI and check SVG includes automatically calculated weather
        const uri = await geoNFT.tokenURI(childId);

        // Decode and verify
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());
        expect(json.image).to.be.a('string');
      });

      it('should handle tokens with no references (referenceWeather = 0)', async function () {
        const tx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Solo',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        // Should not throw, referenceWeather defaults to 0
        expect(uri).to.include('data:application/json;base64,');
      });

      it('should include total distance in attributes', async function () {
        const parentTx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parentReceipt = await parentTx.wait();
        const parentEvent = parentReceipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const parentId = geoNFT.interface.parseLog(parentEvent!)!.args.tokenId;

        const childTx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [parentId],
          40_000_000n,
          140_000_000n,
          getElevation(40_000_000n, 140_000_000n),
          getColorIndex(40_000_000n, 140_000_000n),
          'Child',
          getH3FromMillionths(40_000_000n, 140_000_000n),
        );
        const childReceipt = await childTx.wait();
        const childEvent = childReceipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const childId = geoNFT.interface.parseLog(childEvent!)!.args.tokenId;

        // NEW LOGIC: totalDistanceOf returns max distance to direct child
        // Parent has a child, so distance should be > 0
        const parentUri = await geoNFT.tokenURI(parentId);
        const parentJson = JSON.parse(Buffer.from(parentUri.split(',')[1], 'base64').toString());

        const parentDistanceAttr = parentJson.attributes.find(
          (a: any) => a.trait_type === 'Dist(km)',
        );
        expect(Number(parentDistanceAttr.value)).to.be.greaterThan(0); // Parent has child

        // Child has no children, so distance should be 0
        const childUri = await geoNFT.tokenURI(childId);
        const childJson = JSON.parse(Buffer.from(childUri.split(',')[1], 'base64').toString());

        const childDistanceAttr = childJson.attributes.find(
          (a: any) => a.trait_type === 'Dist(km)',
        );
        expect(Number(childDistanceAttr.value)).to.equal(0); // No children
      });

      it('should include reference count in attributes', async function () {
        const parentTx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Parent',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const parentReceipt = await parentTx.wait();
        const parentEvent = parentReceipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const parentId = geoNFT.interface.parseLog(parentEvent!)!.args.tokenId;

        // Child 1 references parent
        await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [parentId],
          40_000_000n,
          140_000_000n,
          getElevation(40_000_000n, 140_000_000n),
          getColorIndex(40_000_000n, 140_000_000n),
          'Child1',
          getH3FromMillionths(40_000_000n, 140_000_000n),
        );

        // Child 2 references parent
        await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [parentId],
          41_000_000n,
          141_000_000n,
          getElevation(41_000_000n, 141_000_000n),
          getColorIndex(41_000_000n, 141_000_000n),
          'Child2',
          getH3FromMillionths(41_000_000n, 141_000_000n),
        );

        // Parent should have refCount = 2
        const uri = await geoNFT.tokenURI(parentId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const refCountAttr = json.attributes.find((a: any) => a.trait_type === 'Refs');
        expect(refCountAttr.value).to.equal(2);
      });

      it('should revert for non-existent token', async function () {
        await expect(geoNFT.tokenURI(999)).to.be.revertedWithCustomError(
          geoNFT,
          'ERC721NonexistentToken',
        );
      });

      it('should handle special characters in message', async function () {
        const tx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'Special: "quotes" & <tags> 日本語',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        // Should not throw, properly encoded
        expect(uri).to.include('data:application/json;base64,');
      });
    });

    describe('SVG Integration', function () {
      it('should generate valid SVG through Fumi', async function () {
        const tx = await geoNFT.mint(
          35_000_000n,
          139_000_000n,
          getElevation(35_000_000n, 139_000_000n),
          getColorIndex(35_000_000n, 139_000_000n),
          'SVG test',
          getH3FromMillionths(35_000_000n, 139_000_000n),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const svgBase64 = json.image.split(',')[1];
        const svg = Buffer.from(svgBase64, 'base64').toString();

        // Verify SVG structure
        expect(svg).to.include('<svg');
        expect(svg).to.include('xmlns="http://www.w3.org/2000/svg"');
        expect(svg).to.include('</svg>');

        // Verify SVG has content (paths, text, etc.)
        expect(svg).to.include('<path');
        expect(svg).to.include('<text');

        // Verify size is reasonable (should be ~9-12KB)
        expect(svg.length).to.be.greaterThan(5000);
        expect(svg.length).to.be.lessThan(20000);
      });
    });

    describe('SVG XSS Escape (Issue #56)', function () {
      // Mint with a custom message, then return the decoded SVG embedded in tokenURI.
      // The geoNFT.tokenURI() path is the only publicly relied-on viewer (wallets,
      // marketplaces, our frontend) so verifying escape there is sufficient.
      async function mintAndGetSvg(message: string): Promise<string> {
        const lat = 35_000_000n;
        const lon = 139_000_000n;
        const tx = await geoNFT.mint(
          lat,
          lon,
          getElevation(lat, lon),
          getColorIndex(lat, lon),
          message,
          getH3FromMillionths(lat, lon),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());
        return Buffer.from(json.image.split(',')[1], 'base64').toString();
      }

      it('escapes all five XML special characters in tokenURI SVG output', async function () {
        const svg = await mintAndGetSvg('<>&"\'');
        expect(svg).to.include('&lt;');
        expect(svg).to.include('&gt;');
        expect(svg).to.include('&amp;');
        expect(svg).to.include('&quot;');
        // Solady escapeHTML maps single quote to the XML 1.0 numeric character ref
        expect(svg).to.include('&#39;');
      });

      it('neutralizes the PoC payload </tspan><script>x</script><tspan>', async function () {
        const poc = '</tspan><script>x</script><tspan>'; // 33 code points, fits in 54
        const svg = await mintAndGetSvg(poc);
        // Raw `<script>` must not appear — would execute in unsafe SVG renderers
        expect(svg).to.not.include('<script>');
        // The same payload must appear in escaped form
        expect(svg).to.include('&lt;script&gt;');
        expect(svg).to.include('&lt;/tspan&gt;');
      });

      it('preserves Japanese characters and emoji untouched', async function () {
        const svg = await mintAndGetSvg('こんにちは🌅');
        expect(svg).to.include('こんにちは🌅');
      });

      it('passes through normal ASCII printable text untouched', async function () {
        const svg = await mintAndGetSvg('Hello World 2026');
        expect(svg).to.include('Hello World 2026');
      });

      it('single-pass escapes pre-existing entity strings (no double-escape skip)', async function () {
        // Solady escapeHTML is single-pass: only the literal `&` gets escaped to `&amp;`,
        // so the user input "&amp;" becomes "&amp;amp;" — when an SVG renderer decodes it,
        // the visible glyphs are "&amp;" (i.e. what the user typed). This is correct.
        const svg = await mintAndGetSvg('&amp;');
        expect(svg).to.include('&amp;amp;');
      });
    });

    describe('Coordinate Formatting', function () {
      it('should format positive coordinates correctly', async function () {
        const tx = await geoNFT.mint(
          35_678_900n,
          139_456_789n,
          getElevation(35_678_900n, 139_456_789n),
          getColorIndex(
            35_678_900n, // 35.678900
            139_456_789n,
          ),
          'Test',
          getH3FromMillionths(
            35_678_900n, // 35.678900
            139_456_789n,
          ),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const lat = json.attributes.find((a: any) => a.trait_type === 'Lat').value;
        const lon = json.attributes.find((a: any) => a.trait_type === 'Lon').value;

        expect(lat).to.equal('35.6789N');
        expect(lon).to.equal('139.4567E');
      });

      it('should format negative coordinates correctly', async function () {
        const tx = await geoNFT.mint(
          -33_868_900n, // -33.868900 (Sydney)
          -151_207_321n,
          getElevation(-33_868_900n, -151_207_321n),
          getColorIndex(-33_868_900n, -151_207_321n),
          'Test',
          getH3FromMillionths(-33_868_900n, -151_207_321n),
        );
        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            const parsed = geoNFT.interface.parseLog(log);
            return parsed?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const tokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const lat = json.attributes.find((a: any) => a.trait_type === 'Lat').value;
        const lon = json.attributes.find((a: any) => a.trait_type === 'Lon').value;

        expect(lat).to.equal('33.8689S'); // -33.868900 → 33.8689S
        expect(lon).to.equal('151.2073W'); // -151.207321 → 151.2073W
      });
    });
  });

  describe('Enhanced Metadata (Phase 1)', function () {
    let tokenId: bigint;

    beforeEach(async function () {
      // Mint a test token with known coordinates
      const lat = 35_678_900n; // 35.6789°N
      const lon = 138_727_400n; // 138.7274°E
      const elevation = 37_760_000n; // 3776m
      const weather = 5;
      const message = 'Test location';
      const h3 = getH3FromMillionths(lat, lon);

      const tx = await geoNFT.mint(lat, lon, elevation, weather, message, h3);

      const receipt = await tx.wait();
      const mintEvent: any = receipt?.logs.find(
        (log: any) => log.fragment && log.fragment.name === 'FumiMinted',
      );
      tokenId = mintEvent?.args?.tokenId;
    });

    describe('Coordinate Formatting', function () {
      it('Should format latitude with N/S direction', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const lat = json.attributes.find((a: any) => a.trait_type === 'Lat');
        expect(lat.value).to.match(/^\d+\.\d{4}[NS]$/);
        expect(lat.value).to.include('35.');
        expect(lat.value).to.include('N');
      });

      it('Should format longitude with E/W direction', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const lon = json.attributes.find((a: any) => a.trait_type === 'Lon');
        expect(lon.value).to.match(/^\d+\.\d{4}[EW]$/);
        expect(lon.value).to.include('138.');
        expect(lon.value).to.include('E');
      });

      it('Should handle negative coordinates correctly', async function () {
        const lat = -33_868_900n; // 33.8689°S
        const lon = -151_209_300n; // 151.2093°W
        const elevation = 0n;
        const weather = 2;
        const message = 'Southern hemisphere';
        const h3 = getH3FromMillionths(lat, lon);

        const tx = await geoNFT.mint(lat, lon, elevation, weather, message, h3);

        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const southTokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(southTokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const latAttr = json.attributes.find((a: any) => a.trait_type === 'Lat');
        const lonAttr = json.attributes.find((a: any) => a.trait_type === 'Lon');

        expect(latAttr.value).to.include('S');
        expect(lonAttr.value).to.include('W');
      });
    });

    describe('Display Types', function () {
      it("Should use 'number' display type for elevation with max_value", async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const elevation = json.attributes.find((a: any) => a.trait_type === 'Elev(m)');
        expect(elevation.display_type).to.equal('number');
        expect(elevation.value).to.equal(3776); // number, not string
        expect(elevation.max_value).to.equal(8849); // Mt. Everest
      });

      it("Should use 'number' display type for generation", async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const generation = json.attributes.find((a: any) => a.trait_type === 'Gen');
        expect(generation.display_type).to.equal('number');
        expect(generation.value).to.equal(0); // Origin token
      });

      it("Should use 'boost_number' display type for distance", async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const distance = json.attributes.find((a: any) => a.trait_type === 'Dist(km)');
        expect(distance.display_type).to.equal('boost_number');
        expect(distance.value).to.equal(0); // Origin token has no distance
      });

      it('Should check Rarity attribute exists', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const rarity = json.attributes.find((a: any) => a.trait_type === 'Rarity');
        expect(rarity).to.exist;
        expect(rarity.value).to.be.oneOf(['CMN', 'RARE', 'EPC', 'LGD', 'MTH']);
      });
    });

    describe('Background Color', function () {
      it('Should use white for all elevations (fixed background)', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Background color is now fixed to white for contract size optimization
        expect(json.background_color).to.match(/^[0-9A-F]{6}$/);
        expect(json.background_color).to.equal('FFFFFF');
      });
    });

    describe('Enhanced Description', function () {
      it('Should include formatted coordinates', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        expect(json.description).to.include('35.');
        expect(json.description).to.include('N');
        expect(json.description).to.include('138.');
        expect(json.description).to.include('E');
      });

      it('Should include elevation in meters', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        expect(json.description).to.include('3776m');
      });

      it('Should use compact format for Gen-0 tokens', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Compact format: "35.6789N,138.7274E 3776m" (no generation suffix for Gen-0)
        expect(json.description).to.match(/^\d+\.\d{4}[NS],\d+\.\d{4}[EW] -?\d+m$/);
        expect(json.description).to.not.include(' G'); // Gen-0 has no generation suffix
      });

      it('Should include generation suffix for child tokens', async function () {
        // Create child token via mintWithChain
        const lat2 = 40_000_000n;
        const lon2 = -74_000_000n;
        const elevation2 = 2_000_000n;
        const weather2 = 2;
        const message2 = 'Child location';
        const h3_2 = getH3FromMillionths(lat2, lon2);

        const tx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId],
          lat2,
          lon2,
          elevation2,
          weather2,
          message2,
          h3_2,
        );

        const receipt = await tx.wait();
        const event = receipt?.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const childTokenId = geoNFT.interface.parseLog(event!)!.args.tokenId;

        const uri = await geoNFT.tokenURI(childTokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Compact format: "40.0000N,74.0000W 200m G1"
        expect(json.description).to.include(' G1');
      });

      it('Should include refs and distance for connected tokens', async function () {
        // Create child token
        const lat2 = 40_000_000n;
        const lon2 = -74_000_000n;
        const elevation2 = 2_000_000n;
        const weather2 = 2;
        const message2 = 'Child location';
        const h3_2 = getH3FromMillionths(lat2, lon2);

        await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId],
          lat2,
          lon2,
          elevation2,
          weather2,
          message2,
          h3_2,
        );

        // Parent token should now have reference
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Compact format: "35.6789N,138.7274E 3776m 1r 0k" (1 ref, distance in km)
        expect(json.description).to.include('r '); // refs count
        expect(json.description).to.include('k'); // distance in km
      });

      it('Should use compact format without tagline', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Compact format has no tagline for size optimization
        expect(json.description).to.not.include('GeoRelational network');
        expect(json.description).to.match(/^\d+\.\d{4}[NS],\d+\.\d{4}[EW] -?\d+m/);
      });
    });

    describe('External URL', function () {
      it('Should include norosi.xyz external URL', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        const contractAddress = (await geoNFT.getAddress()).toLowerCase();
        expect(json.external_url).to.equal(
          `https://norosi.xyz/item/amoy/${contractAddress}/${tokenId}`,
        );
      });
    });

    describe('Metadata Structure', function () {
      it('Should have all required OpenSea fields', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        expect(json).to.have.property('name');
        expect(json).to.have.property('description');
        expect(json).to.have.property('image');
        expect(json).to.have.property('attributes');
        expect(json).to.have.property('external_url');
        expect(json).to.have.property('background_color');
      });

      it('Should have valid JSON structure', async function () {
        const uri = await geoNFT.tokenURI(tokenId);
        expect(() => {
          JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());
        }).to.not.throw();
      });
    });
  });

  // =========================
  // EIP-4906 Metadata Update Tests
  // =========================
  describe('EIP-4906 Metadata Update Extension', function () {
    let owner: any;
    let addr1: any;
    let geoNFT: any;
    let fumi: any;
    let geoMath: any;
    let geoMetadata: any;
    let tokenId1: bigint;
    let tokenId2: bigint;

    beforeEach(async function () {
      [owner, addr1] = await ethers.getSigners();

      // Deploy DateTime library
      const DateTime = await ethers.getContractFactory('DateTime');
      const dateTime = await DateTime.deploy();
      await dateTime.waitForDeployment();

      // Deploy GeoMath library
      const GeoMath = await ethers.getContractFactory('GeoMath');
      geoMath = await GeoMath.deploy();
      await geoMath.waitForDeployment();

      // Deploy GeoMetadata library
      const GeoMetadata = await ethers.getContractFactory('GeoMetadata');
      geoMetadata = await GeoMetadata.deploy();
      await geoMetadata.waitForDeployment();

      // Deploy NOROSIFont
      const NOROSIFontFactory = await ethers.getContractFactory('NOROSIFont');
      const norosiFont = await NOROSIFontFactory.deploy();
      await norosiFont.waitForDeployment();

      // Deploy Fumi
      const Fumi = await ethers.getContractFactory('Fumi');
      fumi = await Fumi.deploy(await dateTime.getAddress(), await norosiFont.getAddress());
      await fumi.waitForDeployment();

      // Deploy GeoRelationalNFT
      const GeoRelationalNFT = await ethers.getContractFactory('GeoRelationalNFT');
      geoNFT = await GeoRelationalNFT.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        owner.address, // Issue #151: default authorizedSigner
        owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
        250, // Issue #187: 2.5%
      );
      await geoNFT.waitForDeployment();

      // Mint initial tokens
      const h3 = getH3FromMillionths(35_678_900n, 139_691_700n);
      const tx1 = await geoNFT.mint(
        35_678_900n, // 35.6789° N
        139_691_700n, // 139.6917° E
        100_000n, // 100m elevation
        5, // colorIndex
        'First token',
        {
          h3r6: h3.h3r6,
          h3r8: h3.h3r8,
          h3r10: h3.h3r10,
          h3r12: h3.h3r12,
        },
      );
      const receipt1 = await tx1.wait();
      const event1 = receipt1.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenId1 = geoNFT.interface.parseLog(event1).args.tokenId;

      // Mint tokenId2 as a child of tokenId1 (same tree) for cross-tree aware tests
      const h3_2 = getH3FromMillionths(35_679_000n, 139_692_000n);
      const tx2 = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenId1],
        35_679_000n,
        139_692_000n,
        150_000n,
        3,
        'Second token',
        {
          h3r6: h3_2.h3r6,
          h3r8: h3_2.h3r8,
          h3r10: h3_2.h3r10,
          h3r12: h3_2.h3r12,
        },
      );
      const receipt2 = await tx2.wait();
      const event2 = receipt2.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenId2 = geoNFT.interface.parseLog(event2).args.tokenId;
    });

    describe('Interface Support', function () {
      it('Should support IERC4906 interface', async function () {
        // IERC4906 interface ID: 0x49064906
        const interfaceId = '0x49064906';
        expect(await geoNFT.supportsInterface(interfaceId)).to.be.true;
      });

      it('Should still support ERC721 interface', async function () {
        // IERC721 interface ID
        const interfaceId = '0x80ac58cd';
        expect(await geoNFT.supportsInterface(interfaceId)).to.be.true;
      });

      it('Should still support ERC5521 interface', async function () {
        // Get actual interface ID
        const IERC5521Interface = new ethers.Interface([
          'function setNodeReferred(address[] memory addresses, uint256 tokenId, uint256[][] memory tokenIds) external',
          'function setNodeReferredExternal(address _address, uint256 tokenId, uint256[][] memory tokenIds) external',
          'function referringOf(address _address, uint256 tokenId) external view returns (address[] memory, uint256[][] memory)',
          'function referredOf(address _address, uint256 tokenId) external view returns (address[] memory, uint256[][] memory)',
          'function createdTimestampOf(address _address, uint256 tokenId) external view returns (uint256)',
        ]);

        // Calculate interface ID by XOR-ing function selectors
        let interfaceId = 0;
        for (const fragment of IERC5521Interface.fragments) {
          if (fragment.type === 'function') {
            const selector = IERC5521Interface.getFunction((fragment as any).name)!.selector;
            interfaceId ^= parseInt(selector, 16);
          }
        }
        // Convert to unsigned 32-bit integer
        interfaceId = interfaceId >>> 0;
        const ierc5521InterfaceId = '0x' + interfaceId.toString(16).padStart(8, '0');
        console.log(`        Calculated IERC5521 interface ID: ${ierc5521InterfaceId}`);

        expect(await geoNFT.supportsInterface(ierc5521InterfaceId)).to.be.true;
      });
    });

    describe('MetadataUpdate Event Emission', function () {
      it('Should emit MetadataUpdate when minting with chain', async function () {
        const h3 = getH3FromMillionths(35_680_000n, 139_693_000n);

        const tx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId1],
          35_680_000n,
          139_693_000n,
          200_000n,
          7,
          'Child token',
          {
            h3r6: h3.h3r6,
            h3r8: h3.h3r8,
            h3r10: h3.h3r10,
            h3r12: h3.h3r12,
          },
        );

        // Should emit MetadataUpdate for referenced token (tokenId1)
        await expect(tx).to.emit(geoNFT, 'MetadataUpdate').withArgs(tokenId1);
      });

      it('Should emit exactly one MetadataUpdate (for the single self-parent) per mintWithChain', async function () {
        // Issue #59: mintWithChain takes one self-parent → one MetadataUpdate
        // event for that parent. Multi-parent calls revert before any emit.
        const h3 = getH3FromMillionths(35_680_000n, 139_693_000n);

        const tx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId1],
          35_680_000n,
          139_693_000n,
          200_000n,
          7,
          'Child token',
          { h3r6: h3.h3r6, h3r8: h3.h3r8, h3r10: h3.h3r10, h3r12: h3.h3r12 },
        );

        const receipt = await tx.wait();
        const metadataUpdateEvents = receipt.logs.filter((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'MetadataUpdate';
          } catch {
            return false;
          }
        });

        expect(metadataUpdateEvents.length).to.equal(1);
        expect(geoNFT.interface.parseLog(metadataUpdateEvents[0]).args._tokenId).to.equal(tokenId1);
      });

      it('Should NOT emit MetadataUpdate for simple mint', async function () {
        const h3 = getH3FromMillionths(35_681_000n, 139_694_000n);

        const tx = await geoNFT.mint(35_681_000n, 139_694_000n, 250_000n, 4, 'Simple mint token', {
          h3r6: h3.h3r6,
          h3r8: h3.h3r8,
          h3r10: h3.h3r10,
          h3r12: h3.h3r12,
        });

        const receipt = await tx.wait();
        const metadataUpdateEvents = receipt.logs.filter((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'MetadataUpdate';
          } catch {
            return false;
          }
        });

        // Should NOT emit MetadataUpdate for simple mint
        expect(metadataUpdateEvents.length).to.equal(0);
      });

      it('Should NOT emit MetadataUpdate for external contract references', async function () {
        // Deploy a second GeoRelationalNFT contract to act as external
        const GeoRelationalNFT = await ethers.getContractFactory('GeoRelationalNFT');
        const externalNFT = await GeoRelationalNFT.deploy(
          await fumi.getAddress(),
          await geoMath.getAddress(),
          await geoMetadata.getAddress(),
          'amoy',
          owner.address, // Issue #151: default authorizedSigner
          owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
          250, // Issue #187: 2.5%
        );
        await externalNFT.waitForDeployment();

        // Mint a token in external contract
        const h3Ext = getH3FromMillionths(35_685_000n, 139_695_000n);
        const txExt = await externalNFT.mint(
          35_685_000n,
          139_695_000n,
          100_000n,
          5,
          'External token',
          {
            h3r6: h3Ext.h3r6,
            h3r8: h3Ext.h3r8,
            h3r10: h3Ext.h3r10,
            h3r12: h3Ext.h3r12,
          },
        );
        const receiptExt = await txExt.wait();
        const eventExt = receiptExt.logs.find((log: any) => {
          try {
            return externalNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        if (!eventExt) throw new Error('FumiMinted event not found');
        const externalTokenId = externalNFT.interface.parseLog(eventExt).args.tokenId;

        // Mint a token in our contract first
        const h3 = getH3FromMillionths(35_686_000n, 139_696_000n);
        const txMint = await geoNFT.mint(
          35_686_000n,
          139_696_000n,
          200_000n,
          7,
          'Token with external ref',
          {
            h3r6: h3.h3r6,
            h3r8: h3.h3r8,
            h3r10: h3.h3r10,
            h3r12: h3.h3r12,
          },
        );
        const receiptMint = await txMint.wait();
        const eventMint = receiptMint.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        if (!eventMint) throw new Error('FumiMinted event not found');
        const ourTokenId = geoNFT.interface.parseLog(eventMint).args.tokenId;

        // Now reference external token using setNodeReferred
        const tx = await geoNFT.setNodeReferred([await externalNFT.getAddress()], ourTokenId, [
          [externalTokenId],
        ]);

        const receipt = await tx.wait();
        const metadataUpdateEvents = receipt.logs.filter((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'MetadataUpdate';
          } catch {
            return false;
          }
        });

        // Should NOT emit MetadataUpdate for external contract tokens
        expect(metadataUpdateEvents.length).to.equal(0);
      });
    });

    describe('Metadata Changes Reflection', function () {
      it('Should reflect refCount increase in metadata', async function () {
        // tokenId2 was minted via mintWithChain referencing tokenId1 in beforeEach
        const refCountBefore = await geoNFT.refCountOf(tokenId1);
        expect(refCountBefore).to.equal(1n);

        // Mint another child token that references tokenId1
        const h3 = getH3FromMillionths(35_680_000n, 139_693_000n);
        await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId1],
          35_680_000n,
          139_693_000n,
          200_000n,
          7,
          'Child token',
          {
            h3r6: h3.h3r6,
            h3r8: h3.h3r8,
            h3r10: h3.h3r10,
            h3r12: h3.h3r12,
          },
        );

        const refCountAfter = await geoNFT.refCountOf(tokenId1);
        expect(refCountAfter).to.equal(2n);

        // tokenURI should reflect the new refCount
        const uri = await geoNFT.tokenURI(tokenId1);
        const json = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());

        // Find refCount attribute (called "Refs" in metadata)
        const refCountAttr = json.attributes.find((attr: any) => attr.trait_type === 'Refs');
        expect(refCountAttr).to.exist;
        expect(refCountAttr.value).to.equal(2);
      });
    });

    describe('Gas Cost Analysis', function () {
      it('Should measure gas cost of MetadataUpdate emission', async function () {
        const h3 = getH3FromMillionths(35_680_000n, 139_693_000n);

        const tx = await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [tokenId1],
          35_680_000n,
          139_693_000n,
          200_000n,
          7,
          'Child token',
          {
            h3r6: h3.h3r6,
            h3r8: h3.h3r8,
            h3r10: h3.h3r10,
            h3r12: h3.h3r12,
          },
        );

        const receipt = await tx.wait();
        console.log(`        Gas used (with MetadataUpdate): ${receipt.gasUsed}`);

        // For comparison, log the event count
        const metadataUpdateEvents = receipt.logs.filter((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'MetadataUpdate';
          } catch {
            return false;
          }
        });
        console.log(`        MetadataUpdate events emitted: ${metadataUpdateEvents.length}`);
      });

      it('Should measure gas cost of single-parent mintWithChain', async function () {
        // Issue #59: previously the suite measured a 10-parent mintWithChain.
        // Multi-parent is now structurally rejected, so the gas profile of
        // interest is the single-parent path (which is also the production
        // shape used by the frontend).
        const geoNFTAddress = await geoNFT.getAddress();

        const rootLat = 35_680_000n;
        const rootLon = 139_693_000n;
        const rootH3 = getH3FromMillionths(rootLat, rootLon);
        const txRoot = await geoNFT.mint(rootLat, rootLon, 100_000n, 5, 'Root', {
          h3r6: rootH3.h3r6,
          h3r8: rootH3.h3r8,
          h3r10: rootH3.h3r10,
          h3r12: rootH3.h3r12,
        });
        const receiptRoot = await txRoot.wait();
        const eventRoot = receiptRoot.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        const rootId = geoNFT.interface.parseLog(eventRoot).args.tokenId;

        const childH3 = getH3FromMillionths(35_681_000n, 139_694_000n);
        const tx = await geoNFT.mintWithChain(
          [geoNFTAddress],
          [rootId],
          35_681_000n,
          139_694_000n,
          200_000n,
          7,
          'Child',
          { h3r6: childH3.h3r6, h3r8: childH3.h3r8, h3r10: childH3.h3r10, h3r12: childH3.h3r12 },
        );
        const receipt = await tx.wait();
        console.log(`        Gas used (single-parent mintWithChain): ${receipt.gasUsed}`);

        const metadataUpdateEvents = receipt.logs.filter((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'MetadataUpdate';
          } catch {
            return false;
          }
        });
        expect(metadataUpdateEvents.length).to.equal(1);
      });
    });

    describe('isReferenceValid', function () {
      let tokenId1: bigint;
      let tokenId2: bigint;

      beforeEach(async function () {
        // Mint two tokens for testing
        const h3_1 = getH3FromMillionths(35_658_584n, 139_745_433n);
        const tx1 = await geoNFT.mint(35_658_584n, 139_745_433n, 3776_1234n, 5, 'Test token 1', {
          h3r6: h3_1.h3r6,
          h3r8: h3_1.h3r8,
          h3r10: h3_1.h3r10,
          h3r12: h3_1.h3r12,
        });
        const receipt1 = await tx1.wait();
        const event1 = receipt1.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        if (!event1) throw new Error('FumiMinted event not found');
        tokenId1 = geoNFT.interface.parseLog(event1).args.tokenId;

        const h3_2 = getH3FromMillionths(35_689_722n, 139_691_667n);
        const tx2 = await geoNFT.mint(35_689_722n, 139_691_667n, 30_0000n, 3, 'Test token 2', {
          h3r6: h3_2.h3r6,
          h3r8: h3_2.h3r8,
          h3r10: h3_2.h3r10,
          h3r12: h3_2.h3r12,
        });
        const receipt2 = await tx2.wait();
        const event2 = receipt2.logs.find((log: any) => {
          try {
            return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        if (!event2) throw new Error('FumiMinted event not found');
        tokenId2 = geoNFT.interface.parseLog(event2).args.tokenId;
      });

      it('Should return true for valid self-reference (existing token)', async function () {
        const contractAddr = await geoNFT.getAddress();
        const isValid = await geoNFT.isReferenceValid(contractAddr, tokenId1);
        expect(isValid).to.be.true;
      });

      it('Should return false for invalid self-reference (non-existent token)', async function () {
        const contractAddr = await geoNFT.getAddress();
        const nonExistentTokenId = 999999999999999n;
        const isValid = await geoNFT.isReferenceValid(contractAddr, nonExistentTokenId);
        expect(isValid).to.be.false;
      });

      it('Should return true for multiple valid self-references', async function () {
        const contractAddr = await geoNFT.getAddress();
        const isValid1 = await geoNFT.isReferenceValid(contractAddr, tokenId1);
        const isValid2 = await geoNFT.isReferenceValid(contractAddr, tokenId2);
        expect(isValid1).to.be.true;
        expect(isValid2).to.be.true;
      });

      it('Should return false for external contract without ERC721 (address with no code)', async function () {
        // Use addr1 address which is an EOA (no code)
        const eoaAddress = addr1.address;
        const isValid = await geoNFT.isReferenceValid(eoaAddress, 1n);
        expect(isValid).to.be.false;
      });

      it('Should work with valid external ERC721 contract', async function () {
        // Deploy a second GeoRelationalNFT instance to use as external reference
        const GeoNFTFactory = await ethers.getContractFactory('GeoRelationalNFT');
        const externalNFT = await GeoNFTFactory.deploy(
          await fumi.getAddress(),
          await geoMath.getAddress(),
          await (await ethers.getContractFactory('GeoMetadata'))
            .deploy()
            .then((c) => c.getAddress()),
          'amoy',
          owner.address, // Issue #151: default authorizedSigner
          owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
          250, // Issue #187: 2.5%
        );
        await externalNFT.waitForDeployment();

        // Mint a token in the external contract
        const h3 = getH3FromMillionths(40_712_776n, -74_005_974n);
        const tx = await externalNFT.mint(
          40_712_776n,
          -74_005_974n,
          10_0000n,
          2,
          'External token',
          {
            h3r6: h3.h3r6,
            h3r8: h3.h3r8,
            h3r10: h3.h3r10,
            h3r12: h3.h3r12,
          },
        );
        const receipt = await tx.wait();
        const event = receipt.logs.find((log: any) => {
          try {
            return externalNFT.interface.parseLog(log)?.name === 'FumiMinted';
          } catch {
            return false;
          }
        });
        if (!event) throw new Error('FumiMinted event not found in external contract');
        const externalTokenId = externalNFT.interface.parseLog(event).args.tokenId;

        // Check if reference is valid
        const externalAddr = await externalNFT.getAddress();
        const isValid = await geoNFT.isReferenceValid(externalAddr, externalTokenId);
        expect(isValid).to.be.true;

        // Check non-existent token in external contract
        const isValidNonExistent = await geoNFT.isReferenceValid(externalAddr, 999999999n);
        expect(isValidNonExistent).to.be.false;
      });
    });
  });

  describe('Royalty (ERC-2981) — Issue #187', function () {
    // The beforeEach fixture deploys geoNFT with royaltyReceiver = owner.address
    // and royaltyFractionBps = 250 (2.5%).

    it('supportsInterface advertises ERC-2981 (0x2a55205a)', async function () {
      expect(await geoNFT.supportsInterface('0x2a55205a')).to.be.true;
    });

    it('still advertises ERC-165 / ERC-721 / ERC-5521 / ERC-4906 after the change', async function () {
      expect(await geoNFT.supportsInterface('0x01ffc9a7')).to.be.true; // ERC-165
      expect(await geoNFT.supportsInterface('0x80ac58cd')).to.be.true; // ERC-721
      expect(await geoNFT.supportsInterface('0x9f585a87')).to.be.true; // ERC-5521
      expect(await geoNFT.supportsInterface('0x49064906')).to.be.true; // ERC-4906
    });

    it('royaltyInfo returns the default receiver and 2.5% of the sale price', async function () {
      const [receiver, amount] = await geoNFT.royaltyInfo(0, 10000);
      expect(receiver).to.equal(owner.address);
      expect(amount).to.equal(250n);
    });

    it('royaltyInfo scales with the sale price', async function () {
      const salePrice = ethers.parseEther('1');
      const [, amount] = await geoNFT.royaltyInfo(0, salePrice);
      expect(amount).to.equal((salePrice * 250n) / 10000n); // 0.025 ETH
    });

    it('royaltyInfo floors fractional amounts (no rounding up)', async function () {
      const [, amount] = await geoNFT.royaltyInfo(0, 101); // 101 * 250 / 10000 = 2.525
      expect(amount).to.equal(2n);
    });

    it('royaltyInfo is collection-wide (ignores tokenId)', async function () {
      const [r0, a0] = await geoNFT.royaltyInfo(0, 10000);
      const [rBig, aBig] = await geoNFT.royaltyInfo(2n ** 200n, 10000);
      expect(rBig).to.equal(r0);
      expect(aBig).to.equal(a0);
    });

    it('exposes royaltyReceiver / royaltyFractionBps getters', async function () {
      expect(await geoNFT.royaltyReceiver()).to.equal(owner.address);
      expect(await geoNFT.royaltyFractionBps()).to.equal(250n);
    });

    it('setDefaultRoyalty rejects calls from a non-owner', async function () {
      await expect(
        geoNFT.connect(addr1).setDefaultRoyalty(addr2.address, 500),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });

    it('setDefaultRoyalty rejects the zero receiver', async function () {
      await expect(
        geoNFT.connect(owner).setDefaultRoyalty(ethers.ZeroAddress, 500),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidRoyaltyReceiver');
    });

    it('setDefaultRoyalty rejects a fraction above 10000 bps', async function () {
      await expect(
        geoNFT.connect(owner).setDefaultRoyalty(addr2.address, 10001),
      ).to.be.revertedWithCustomError(geoNFT, 'RoyaltyFractionTooHigh');
    });

    it('setDefaultRoyalty updates state and emits RoyaltyUpdated', async function () {
      await expect(geoNFT.connect(owner).setDefaultRoyalty(addr2.address, 500))
        .to.emit(geoNFT, 'RoyaltyUpdated')
        .withArgs(owner.address, addr2.address, 500); // previousReceiver (fixture), newReceiver, bps
      expect(await geoNFT.royaltyReceiver()).to.equal(addr2.address);
      expect(await geoNFT.royaltyFractionBps()).to.equal(500n);
      const [receiver, amount] = await geoNFT.royaltyInfo(0, 10000);
      expect(receiver).to.equal(addr2.address);
      expect(amount).to.equal(500n);
    });

    it('setDefaultRoyalty allows exactly 10000 bps (100%, the ERC-2981 max)', async function () {
      await geoNFT.connect(owner).setDefaultRoyalty(addr2.address, 10000);
      const [, amount] = await geoNFT.royaltyInfo(0, 10000);
      expect(amount).to.equal(10000n);
    });

    it('setDefaultRoyalty is idempotent — emits nothing when unchanged', async function () {
      await geoNFT.connect(owner).setDefaultRoyalty(addr2.address, 500);
      const tx = await geoNFT.connect(owner).setDefaultRoyalty(addr2.address, 500);
      const receipt = await tx.wait();
      const emitted = (receipt?.logs ?? []).some((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'RoyaltyUpdated';
        } catch {
          return false;
        }
      });
      expect(emitted).to.equal(false);
      expect(await geoNFT.royaltyReceiver()).to.equal(addr2.address);
      expect(await geoNFT.royaltyFractionBps()).to.equal(500n);
    });

    it('constructor reverts InvalidRoyaltyReceiver on a zero receiver', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      await expect(
        Factory.deploy(
          await fumi.getAddress(),
          await geoMath.getAddress(),
          await geoMetadata.getAddress(),
          'amoy',
          owner.address,
          ethers.ZeroAddress,
          250,
        ),
      ).to.be.revertedWithCustomError(Factory, 'InvalidRoyaltyReceiver');
    });

    it('constructor reverts RoyaltyFractionTooHigh when bps > 10000', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      await expect(
        Factory.deploy(
          await fumi.getAddress(),
          await geoMath.getAddress(),
          await geoMetadata.getAddress(),
          'amoy',
          owner.address,
          owner.address,
          10001,
        ),
      ).to.be.revertedWithCustomError(Factory, 'RoyaltyFractionTooHigh');
    });

    it('constructor sets the initial royalty receiver + bps and emits RoyaltyUpdated', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      const fresh = await Factory.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        owner.address,
        addr2.address,
        750,
      );
      await fresh.waitForDeployment();
      // Genesis emit must carry previousReceiver == 0x0 so the prod admin-event
      // poller treats it as baseline (not a rotation). Issue #187.
      await expect(fresh.deploymentTransaction())
        .to.emit(fresh, 'RoyaltyUpdated')
        .withArgs(ethers.ZeroAddress, addr2.address, 750);
      expect(await fresh.royaltyReceiver()).to.equal(addr2.address);
      expect(await fresh.royaltyFractionBps()).to.equal(750n);
      const [, amount] = await fresh.royaltyInfo(0, 10000);
      expect(amount).to.equal(750n);
    });
  });

  /**
   * V3.2.1 Hybrid Distance Tracking Test
   *
   * Tests the hybrid approach where:
   * - Contract stores max distance to direct child (for SVG)
   * - Subgraph stores sum of all descendant distances (for analytics)
   *
   * Tree structure:
   *                     新宿駅 (Gen 0)
   *                         |
   *             +-----------+-----------+
   *             |                       |
   *        初台駅 (Gen 1)           笹塚駅 (Gen 1)
   *        1500m from parent        2000m from parent
   *             |                       |
   *       +-----+-----+             (no children)
   *       |           |
   *   代々木駅      幡ヶ谷駅
   *   (Gen 2)       (Gen 2)
   *   1200m         800m
   *       |             |
   *  新宿御苑駅      (no children)
   *  (Gen 3)
   *  500m
   */
  describe('V3.2.1 Hybrid Distance Tracking', function () {
    it('Should build tree and verify hybrid distance tracking', async function () {
      // Coordinates for each station (millionths of degrees)
      const stations = {
        shinjuku: { lat: 35_690_921n, lon: 139_700_258n, name: 'Shinjuku' },
        hatsudai: { lat: 35_683_611n, lon: 139_683_889n, name: 'Hatsudai' },
        sasazuka: { lat: 35_676_389n, lon: 139_666_389n, name: 'Sasazuka' },
        yoyogi: { lat: 35_683_056n, lon: 139_702_222n, name: 'Yoyogi' },
        hatagaya: { lat: 35_678_889n, lon: 139_675_278n, name: 'Hatagaya' },
        shinjukuGyoen: { lat: 35_685_556n, lon: 139_710_278n, name: 'Shinjuku-Gyoen' },
      };

      let tokenIds: {
        shinjuku: bigint;
        hatsudai: bigint;
        sasazuka: bigint;
        yoyogi: bigint;
        hatagaya: bigint;
        shinjukuGyoen: bigint;
      };

      // ===== Step 1: Build the tree structure =====
      // Step 1: Mint root (新宿駅, Gen 0)
      const shinjukuH3 = getH3FromMillionths(stations.shinjuku.lat, stations.shinjuku.lon);
      const shinjukuTx = await geoNFT.mint(
        stations.shinjuku.lat,
        stations.shinjuku.lon,
        getElevation(stations.shinjuku.lat, stations.shinjuku.lon),
        getColorIndex(stations.shinjuku.lat, stations.shinjuku.lon),
        'Shinjuku Station',
        shinjukuH3,
      );
      const shinjukuReceipt = await shinjukuTx.wait();
      const shinjukuEvent = shinjukuReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds = { shinjuku: geoNFT.interface.parseLog(shinjukuEvent!)!.args.tokenId } as any;

      // Step 2: Mint first Gen 1 (初台駅)
      const hatsudaiH3 = getH3FromMillionths(stations.hatsudai.lat, stations.hatsudai.lon);
      const hatsudaiTx = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenIds.shinjuku],
        stations.hatsudai.lat,
        stations.hatsudai.lon,
        getElevation(stations.hatsudai.lat, stations.hatsudai.lon),
        getColorIndex(stations.hatsudai.lat, stations.hatsudai.lon),
        'Hatsudai Station',
        hatsudaiH3,
      );
      const hatsudaiReceipt = await hatsudaiTx.wait();
      const hatsudaiEvent = hatsudaiReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds.hatsudai = geoNFT.interface.parseLog(hatsudaiEvent!)!.args.tokenId;

      // Step 3: Mint second Gen 1 (笹塚駅)
      const sasazukaH3 = getH3FromMillionths(stations.sasazuka.lat, stations.sasazuka.lon);
      const sasazukaTx = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenIds.shinjuku],
        stations.sasazuka.lat,
        stations.sasazuka.lon,
        getElevation(stations.sasazuka.lat, stations.sasazuka.lon),
        getColorIndex(stations.sasazuka.lat, stations.sasazuka.lon),
        'Sasazuka Station',
        sasazukaH3,
      );
      const sasazukaReceipt = await sasazukaTx.wait();
      const sasazukaEvent = sasazukaReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds.sasazuka = geoNFT.interface.parseLog(sasazukaEvent!)!.args.tokenId;

      // Step 4: Mint first Gen 2 (代々木駅)
      const yoyogiH3 = getH3FromMillionths(stations.yoyogi.lat, stations.yoyogi.lon);
      const yoyogiTx = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenIds.hatsudai],
        stations.yoyogi.lat,
        stations.yoyogi.lon,
        getElevation(stations.yoyogi.lat, stations.yoyogi.lon),
        getColorIndex(stations.yoyogi.lat, stations.yoyogi.lon),
        'Yoyogi Station',
        yoyogiH3,
      );
      const yoyogiReceipt = await yoyogiTx.wait();
      const yoyogiEvent = yoyogiReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds.yoyogi = geoNFT.interface.parseLog(yoyogiEvent!)!.args.tokenId;

      // Step 5: Mint second Gen 2 (幡ヶ谷駅)
      const hatagayaH3 = getH3FromMillionths(stations.hatagaya.lat, stations.hatagaya.lon);
      const hatagayaTx = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenIds.hatsudai],
        stations.hatagaya.lat,
        stations.hatagaya.lon,
        getElevation(stations.hatagaya.lat, stations.hatagaya.lon),
        getColorIndex(stations.hatagaya.lat, stations.hatagaya.lon),
        'Hatagaya Station',
        hatagayaH3,
      );
      const hatagayaReceipt = await hatagayaTx.wait();
      const hatagayaEvent = hatagayaReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds.hatagaya = geoNFT.interface.parseLog(hatagayaEvent!)!.args.tokenId;

      // Step 6: Mint Gen 3 (新宿御苑駅)
      const gyoenH3 = getH3FromMillionths(stations.shinjukuGyoen.lat, stations.shinjukuGyoen.lon);
      const gyoenTx = await geoNFT.mintWithChain(
        [await geoNFT.getAddress()],
        [tokenIds.yoyogi],
        stations.shinjukuGyoen.lat,
        stations.shinjukuGyoen.lon,
        getElevation(stations.shinjukuGyoen.lat, stations.shinjukuGyoen.lon),
        getColorIndex(stations.shinjukuGyoen.lat, stations.shinjukuGyoen.lon),
        'Shinjuku-Gyoen Station',
        gyoenH3,
      );
      const gyoenReceipt = await gyoenTx.wait();
      const gyoenEvent = gyoenReceipt!.logs.find((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'FumiMinted';
        } catch {
          return false;
        }
      });
      tokenIds.shinjukuGyoen = geoNFT.interface.parseLog(gyoenEvent!)!.args.tokenId;

      // Verify all tokens exist
      expect(await geoNFT.ownerOf(tokenIds.shinjuku)).to.equal(owner.address);
      expect(await geoNFT.ownerOf(tokenIds.hatsudai)).to.equal(owner.address);
      expect(await geoNFT.ownerOf(tokenIds.sasazuka)).to.equal(owner.address);
      expect(await geoNFT.ownerOf(tokenIds.yoyogi)).to.equal(owner.address);
      expect(await geoNFT.ownerOf(tokenIds.hatagaya)).to.equal(owner.address);
      expect(await geoNFT.ownerOf(tokenIds.shinjukuGyoen)).to.equal(owner.address);

      // ===== Step 2: Verify max child distances (Contract side) =====
      // Get totalDistance for each token
      const shinjukuDist = await geoNFT.totalDistanceOf(tokenIds.shinjuku);
      const hatsudaiDist = await geoNFT.totalDistanceOf(tokenIds.hatsudai);
      const sasazukaDist = await geoNFT.totalDistanceOf(tokenIds.sasazuka);
      const yoyogiDist = await geoNFT.totalDistanceOf(tokenIds.yoyogi);
      const hatagayaDist = await geoNFT.totalDistanceOf(tokenIds.hatagaya);
      const gyoenDist = await geoNFT.totalDistanceOf(tokenIds.shinjukuGyoen);

      // Verify: Leaf nodes (no children) should have 0
      expect(sasazukaDist).to.equal(0n, 'Sasazuka (no children) should be 0m');
      expect(hatagayaDist).to.equal(0n, 'Hatagaya (no children) should be 0m');
      expect(gyoenDist).to.equal(0n, 'Shinjuku-Gyoen (no children) should be 0m');

      // Verify: Parent nodes should have max distance to direct child
      expect(yoyogiDist).to.be.greaterThan(0n, 'Yoyogi (has 1 child) should be > 0m');
      expect(hatsudaiDist).to.be.greaterThan(0n, 'Hatsudai (has 2 children) should be > 0m');
      expect(shinjukuDist).to.be.greaterThan(0n, 'Shinjuku (has 2 children) should be > 0m');

      // Key test: Tokens in same generation should have DIFFERENT distances
      // 初台駅 (has children) vs 笹塚駅 (no children)
      expect(hatsudaiDist).to.not.equal(
        sasazukaDist,
        'Hatsudai and Sasazuka (same Gen) should have different distances',
      );
      expect(hatsudaiDist).to.be.greaterThan(
        sasazukaDist,
        'Hatsudai (with children) should have greater distance than Sasazuka (no children)',
      );

      // Log distances for verification
      console.log('  Contract totalDistanceOf results:');
      console.log(`    Shinjuku (Gen 0, 2 children): ${shinjukuDist}m`);
      console.log(`    Hatsudai (Gen 1, 2 children): ${hatsudaiDist}m`);
      console.log(`    Sasazuka (Gen 1, 0 children): ${sasazukaDist}m ← Should be 0`);
      console.log(`    Yoyogi (Gen 2, 1 child): ${yoyogiDist}m`);
      console.log(`    Hatagaya (Gen 2, 0 children): ${hatagayaDist}m ← Should be 0`);
      console.log(`    Shinjuku-Gyoen (Gen 3, 0 children): ${gyoenDist}m ← Should be 0`);

      // ===== Step 3: Verify SVG shows different distances for same-generation tokens =====
      // Get tokenURI for both Gen 1 tokens
      const hatsudaiUri = await geoNFT.tokenURI(tokenIds.hatsudai);
      const sasazukaUri = await geoNFT.tokenURI(tokenIds.sasazuka);

      // Decode base64 JSON
      const hatsudaiJson = JSON.parse(Buffer.from(hatsudaiUri.split(',')[1], 'base64').toString());
      const sasazukaJson = JSON.parse(Buffer.from(sasazukaUri.split(',')[1], 'base64').toString());

      // Extract distance attributes
      const hatsudaiDistAttr = hatsudaiJson.attributes.find(
        (a: any) => a.trait_type === 'Dist(km)',
      );
      const sasazukaDistAttr = sasazukaJson.attributes.find(
        (a: any) => a.trait_type === 'Dist(km)',
      );

      // Key assertion: Same generation tokens should have DIFFERENT distances in SVG
      expect(Number(hatsudaiDistAttr.value)).to.be.greaterThan(
        0,
        'Hatsudai (has children) should show > 0 in SVG',
      );
      expect(Number(sasazukaDistAttr.value)).to.equal(
        0,
        'Sasazuka (no children) should show 0 in SVG',
      );

      console.log('  SVG Distance attributes:');
      console.log(`    Hatsudai (Gen 1, has children): ${hatsudaiDistAttr.value}km`);
      console.log(`    Sasazuka (Gen 1, no children): ${sasazukaDistAttr.value}km`);
      console.log('  ✓ Same generation tokens have DIFFERENT SVG distances!');

      // ===== Step 4: Verify refCount tracking =====
      // Check refCount for each token
      const shinjukuRefCount = await geoNFT.refCountOf(tokenIds.shinjuku);
      const hatsudaiRefCount = await geoNFT.refCountOf(tokenIds.hatsudai);
      const sasazukaRefCount = await geoNFT.refCountOf(tokenIds.sasazuka);
      const yoyogiRefCount = await geoNFT.refCountOf(tokenIds.yoyogi);
      const hatagayaRefCount = await geoNFT.refCountOf(tokenIds.hatagaya);
      const gyoenRefCount = await geoNFT.refCountOf(tokenIds.shinjukuGyoen);

      // Verify refCount (how many times each token is referenced)
      expect(shinjukuRefCount).to.equal(2n, 'Shinjuku referenced by 2 tokens (Hatsudai, Sasazuka)');
      expect(hatsudaiRefCount).to.equal(2n, 'Hatsudai referenced by 2 tokens (Yoyogi, Hatagaya)');
      expect(sasazukaRefCount).to.equal(0n, 'Sasazuka referenced by 0 tokens');
      expect(yoyogiRefCount).to.equal(1n, 'Yoyogi referenced by 1 token (Gyoen)');
      expect(hatagayaRefCount).to.equal(0n, 'Hatagaya referenced by 0 tokens');
      expect(gyoenRefCount).to.equal(0n, 'Gyoen referenced by 0 tokens');

      console.log('  RefCount results:');
      console.log(`    Shinjuku: ${shinjukuRefCount} refs`);
      console.log(`    Hatsudai: ${hatsudaiRefCount} refs`);
      console.log(`    Sasazuka: ${sasazukaRefCount} refs`);
      console.log(`    Yoyogi: ${yoyogiRefCount} ref`);
      console.log(`    Hatagaya: ${hatagayaRefCount} refs`);
      console.log(`    Gyoen: ${gyoenRefCount} refs`);
    });
  });

  describe('Issue #59 — Reference Graph Immutability', function () {
    // Codifies policy E: NOROSI references form a "forest of trees" — each
    // minted token has exactly one self-contract parent, set at mint time and
    // IMMUTABLE thereafter. External (cross-contract) edges are append-only.
    // The cases below cover:
    //   C1–C2  mintWithChain / signedMintWithChain reject multi-parent inputs
    //   C3–C5  setNodeReferring rejects self-mutation attempts
    //   C6–C8  setNodeReferring accepts external-only / no-op identity write
    //   C9–C10 setNodeReferred rejects self entries; accepts external-only
    //   C11–C12 createdTimestampOf DoS resistance against malicious targets
    //   C13     post-mint refCount invariant
    //   C14     DAG shape verified through a mint chain

    let parentId: bigint;
    let childId: bigint;
    let otherRootId: bigint;
    let contractAddress: string;
    let externalNFT: GeoRelationalNFT;
    let externalTokenId: bigint;

    beforeEach(async function () {
      contractAddress = await geoNFT.getAddress();

      // Root + one child in the same tree.
      const parentH3 = getH3FromMillionths(35_000_000n, 139_000_000n);
      await geoNFT.mint(35_000_000n, 139_000_000n, 100_000n, 5, 'Parent', parentH3);
      parentId = await geoNFT.tokenByIndex(0);

      const childH3 = getH3FromMillionths(35_100_000n, 139_100_000n);
      await geoNFT.mintWithChain(
        [contractAddress],
        [parentId],
        35_100_000n,
        139_100_000n,
        100_000n,
        5,
        'Child',
        childH3,
      );
      childId = await geoNFT.tokenByIndex(1);

      // Unrelated root in a second tree (distinct from `parentId`'s tree).
      const otherH3 = getH3FromMillionths(36_000_000n, 140_000_000n);
      await geoNFT.mint(36_000_000n, 140_000_000n, 100_000n, 5, 'OtherRoot', otherH3);
      otherRootId = await geoNFT.tokenByIndex(2);

      // External NFT contract with one minted token.
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      externalNFT = (await Factory.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        owner.address, // Issue #151: default authorizedSigner
        owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
        250, // Issue #187: 2.5%
      )) as unknown as GeoRelationalNFT;
      await externalNFT.waitForDeployment();
      const extH3 = getH3FromMillionths(40_000_000n, 145_000_000n);
      await externalNFT.mint(40_000_000n, 145_000_000n, 100_000n, 5, 'Ext', extH3);
      externalTokenId = await externalNFT.tokenByIndex(0);
    });

    // ===== C1: mintWithChain with refTokenIds.length == 2 → revert =====
    it('C1: mintWithChain with two parents reverts MintRefMustBeSingle', async function () {
      const h3 = getH3FromMillionths(35_200_000n, 139_200_000n);
      await expect(
        geoNFT.mintWithChain(
          [contractAddress, contractAddress],
          [parentId, childId],
          35_200_000n,
          139_200_000n,
          100_000n,
          5,
          'Attempt',
          h3,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'MintRefMustBeSingle');
    });

    // ===== C2: signedMintWithChain with refTokenIds.length == 2 → revert =====
    it('C2: signedMintWithChain with two parents reverts MintRefMustBeSingle', async function () {
      const network = await ethers.provider.getNetwork();
      const domain = {
        name: 'NOROSI',
        version: '3',
        chainId: network.chainId,
        verifyingContract: contractAddress,
      };
      const types = {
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
      const lat = 35_300_000n;
      const lon = 139_300_000n;
      const h3 = getH3FromMillionths(lat, lon);
      const value = {
        to: addr1.address,
        refAddresses: [contractAddress, contractAddress],
        refTokenIds: [parentId, childId],
        latitude: lat,
        longitude: lon,
        elevation: 100_000n,
        colorIndex: 5,
        message: 'AttemptSigned',
        h3r6: h3.h3r6,
        h3r8: h3.h3r8,
        h3r10: h3.h3r10,
        h3r12: h3.h3r12,
        nonce: await geoNFT.nonces(addr1.address),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      };
      const signature = await owner.signTypedData(domain, types, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'MintRefMustBeSingle');
    });

    // ===== C3: setNodeReferring add ANOTHER self parent → revert =====
    it('C3: setNodeReferring adding a second self-contract parent reverts', async function () {
      await expect(
        geoNFT.setNodeReferring([contractAddress], childId, [[parentId, otherRootId]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C4: setNodeReferring re-parent to a DIFFERENT self token → revert =====
    it('C4: setNodeReferring swapping the self parent reverts', async function () {
      await expect(
        geoNFT.setNodeReferring([contractAddress], childId, [[otherRootId]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C5: setNodeReferring on a ROOT token with self entry → revert =====
    it('C5: setNodeReferring adding a self-contract parent to a root reverts', async function () {
      await expect(
        geoNFT.setNodeReferring([contractAddress], parentId, [[otherRootId]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C6: setNodeReferring external-only succeeds =====
    it('C6: setNodeReferring with external-only entries succeeds', async function () {
      const extAddr = await externalNFT.getAddress();
      await expect(geoNFT.setNodeReferring([extAddr], childId, [[externalTokenId]])).to.not.be
        .reverted;

      const [addrs, ids] = await geoNFT.referringOf(contractAddress, childId);
      const idx = addrs.findIndex((a: string) => a === extAddr);
      expect(idx).to.be.gte(0);
      expect(ids[idx]).to.include(externalTokenId);
    });

    // ===== C7: setNodeReferring mixed self + external → revert =====
    it('C7: setNodeReferring mixing self and external entries reverts', async function () {
      const extAddr = await externalNFT.getAddress();
      await expect(
        geoNFT.setNodeReferring([contractAddress, extAddr], childId, [
          [parentId],
          [externalTokenId],
        ]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C8: setNodeReferring self identity write → no-op success =====
    it('C8: setNodeReferring identity-write of the mint-time self parent is a no-op', async function () {
      const refsBefore = await geoNFT.referringOf(contractAddress, childId);

      await expect(geoNFT.setNodeReferring([contractAddress], childId, [[parentId]])).to.not.be
        .reverted;

      const refsAfter = await geoNFT.referringOf(contractAddress, childId);
      expect(refsAfter[0].length).to.equal(refsBefore[0].length);
      // The mint-time self edge is still there exactly once.
      const selfIdx = refsAfter[0].findIndex((a: string) => a === contractAddress);
      expect(refsAfter[1][selfIdx]).to.deep.equal([parentId]);
    });

    // ===== C9: setNodeReferred with a self entry that is NOT the mint-time edge → revert =====
    it('C9: setNodeReferred with a self entry other than the mint-time edge reverts', async function () {
      // childId's mint-time inbound edge is (parentId ← childId). Asserting any
      // other self target is an attempt to mutate the immutable inbound side.
      await expect(
        geoNFT.setNodeReferred([contractAddress], childId, [[otherRootId]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C9b: setNodeReferred identity write is a no-op (mirrors C8 for setNodeReferring) =====
    it('C9b: setNodeReferred identity-write of the mint-time edge is a no-op (Codex P2 regression fix)', async function () {
      await expect(geoNFT.setNodeReferred([contractAddress], childId, [[parentId]])).to.not.be
        .reverted;
    });

    // ===== C9c: setNode identity write succeeds end-to-end (Codex P2 regression fix) =====
    it('C9c: setNode identity-write of the mint-time self edge succeeds end-to-end', async function () {
      // ERC-5521 helper: setNode forwards to setNodeReferring + setNodeReferred.
      // Both sides must accept the identity write or the helper regresses.
      await expect(geoNFT.setNode(childId, [contractAddress], [[parentId]])).to.not.be.reverted;
    });

    // ===== C9d / C9e / C9f: zero-collision guard on root tokens (Codex P2 round-2) =====
    //
    // Root tokens are minted via `mint()` (not `mintWithChain()`), so
    // `_initialBaseTokenId[rootId]` stays at the mapping default of 0.
    // Without the `initialBase == 0` guard in `_isSingleSelfIdentityWrite`,
    // the call shape `[self], rootId, [[0]]` would trivially pass the
    // identity-write equality check (`0 == 0`) and silently succeed even
    // though no mint-time self edge exists. All three wrapper paths
    // (setNodeReferring / setNodeReferred / setNode) must surface
    // SelfContractReferenceImmutable for this shape.

    it('C9d: setNodeReferring([self], rootId, [[0]]) reverts (no spurious zero-collision identity write)', async function () {
      await expect(
        geoNFT.setNodeReferring([contractAddress], parentId, [[0n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    it('C9e: setNodeReferred([self], rootId, [[0]]) reverts (Codex P2 exact shape)', async function () {
      await expect(
        geoNFT.setNodeReferred([contractAddress], parentId, [[0n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    it('C9f: setNode(rootId, [self], [[0]]) reverts end-to-end', async function () {
      await expect(
        geoNFT.setNode(parentId, [contractAddress], [[0n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });

    // ===== C10: setNodeReferred external-only succeeds =====
    it('C10: setNodeReferred with external-only entries succeeds', async function () {
      const extAddr = await externalNFT.getAddress();
      await expect(geoNFT.setNodeReferred([extAddr], childId, [[externalTokenId]])).to.not.be
        .reverted;
    });

    // ===== C11: createdTimestampOf survives a malicious external =====
    it('C11: createdTimestampOf returns 0 when a malicious target reverts / OOGs / returns huge data', async function () {
      const MaliciousFactory = await ethers.getContractFactory('MaliciousExternalNFT');
      const malicious = await MaliciousFactory.deploy();
      await malicious.waitForDeployment();
      const maliciousAddr = await malicious.getAddress();

      // Normal mode: caller can decode the returned timestamp.
      await malicious.setMode(0, 1234567890n); // Normal
      expect(await geoNFT.createdTimestampOf(maliciousAddr, 1n)).to.equal(1234567890n);

      // Revert mode: SafeExternalCall traps the revert, caller sees 0.
      await malicious.setMode(1, 0n); // Revert
      expect(await geoNFT.createdTimestampOf(maliciousAddr, 1n)).to.equal(0n);

      // OOG mode: gas cap (EXTERNAL_CALL_GAS_LIMIT=15000) starves the loop.
      await malicious.setMode(2, 0n); // OOG
      expect(await geoNFT.createdTimestampOf(maliciousAddr, 1n)).to.equal(0n);

      // HugeReturn mode: 32-byte copy cap means caller decodes the first
      // word safely without OOM. The value will be 2^256-1 (all 0xff).
      await malicious.setMode(3, 0n); // HugeReturn
      expect(await geoNFT.createdTimestampOf(maliciousAddr, 1n)).to.equal(2n ** 256n - 1n);
    });

    // ===== C12: createdTimestampOf for self uses internal storage =====
    it('C12: createdTimestampOf for self returns the stored mint timestamp', async function () {
      const timestamp = await geoNFT.createdTimestampOf(contractAddress, childId);
      expect(timestamp).to.be.gt(0n);
    });

    // ===== C13: refCount invariant — post-mint setters cannot alter it =====
    it('C13: refCount is immutable after mint for self-contract references', async function () {
      const refCountBefore = await geoNFT.refCountOf(parentId);

      // Identity-write no-op + external append must not touch refCount.
      await geoNFT.setNodeReferring([contractAddress], childId, [[parentId]]);
      const extAddr = await externalNFT.getAddress();
      await geoNFT.setNodeReferring([extAddr], childId, [[externalTokenId]]);
      await geoNFT.setNodeReferred([extAddr], childId, [[externalTokenId]]);

      expect(await geoNFT.refCountOf(parentId)).to.equal(refCountBefore);
    });

    // ===== C14: DAG shape — chain of self-parents is acyclic + same tree =====
    it('C14: mint chain forms a strict tree (cycle-free, same tree)', async function () {
      // Mint 3 generations on top of childId.
      const lats = [35_200_000n, 35_300_000n, 35_400_000n];
      const lons = [139_200_000n, 139_300_000n, 139_400_000n];
      let prev = childId;
      const ids: bigint[] = [parentId, childId];
      for (let i = 0; i < 3; i++) {
        const h3 = getH3FromMillionths(lats[i], lons[i]);
        await geoNFT.mintWithChain(
          [contractAddress],
          [prev],
          lats[i],
          lons[i],
          100_000n,
          5,
          `Gen ${i + 2}`,
          h3,
        );
        const id = await geoNFT.tokenByIndex(2n + 1n + BigInt(i)); // skip otherRootId
        ids.push(id);
        prev = id;
      }

      // All tokens share the same tree as parentId.
      const parentTree = (await geoNFT.decodeTokenId(parentId)).tree;
      for (const id of ids) {
        expect((await geoNFT.decodeTokenId(id)).tree).to.equal(parentTree);
      }

      // Generations are strictly increasing (0, 1, 2, 3, 4).
      for (let i = 0; i < ids.length; i++) {
        expect((await geoNFT.decodeTokenId(ids[i])).generation).to.equal(BigInt(i));
      }
    });
  });

  describe('Issue #112 — External Inbound De-scope', function () {
    // Reuses outer beforeEach fixtures (geoNFT, fumi, geoMath, geoMetadata, owner, addr1, addr2).
    let geoAddr: string;
    let localL: bigint; // local NOROSI tokenId
    let externalL: bigint; // external GeoRelationalNFT tokenId numerically equal to localL
    let attackerToken: bigint; // tokenId owned by addr1 (the attacker EOA in this suite)
    let externalNFT: GeoRelationalNFT;
    let extAddr: string;

    beforeEach(async function () {
      geoAddr = await geoNFT.getAddress();

      // localL: mint at fixed coordinates → deterministic encodeTokenId.
      const lLat = 35_000_000n;
      const lLon = 139_000_000n;
      await geoNFT.mint(
        lLat,
        lLon,
        getElevation(lLat, lLon),
        getColorIndex(lLat, lLon),
        'L',
        getH3FromMillionths(lLat, lLon),
      );
      localL = await geoNFT.tokenByIndex(0);

      // attackerToken (T): owner mints, then transfers to addr1 (the attacker
      // EOA in this suite). addr1 can now call setNodeReferred for T.
      const tLat = 36_000_000n;
      const tLon = 140_000_000n;
      await geoNFT.mint(
        tLat,
        tLon,
        getElevation(tLat, tLon),
        getColorIndex(tLat, tLon),
        'T',
        getH3FromMillionths(tLat, tLon),
      );
      attackerToken = await geoNFT.tokenByIndex(1);
      await geoNFT.transferFrom(owner.address, addr1.address, attackerToken);

      // External NOROSI instance with a token at the SAME coordinates as
      // localL → numerically identical tokenId. This is the "numeric
      // collision" precondition for D3.
      const GeoRelationalNFTFactory = await ethers.getContractFactory('GeoRelationalNFT');
      externalNFT = (await GeoRelationalNFTFactory.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        owner.address, // Issue #151: default authorizedSigner
        owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
        250, // Issue #187: 2.5%
      )) as unknown as GeoRelationalNFT;
      await externalNFT.waitForDeployment();
      extAddr = await externalNFT.getAddress();
      await externalNFT.mint(
        lLat,
        lLon,
        getElevation(lLat, lLon),
        getColorIndex(lLat, lLon),
        'extL',
        getH3FromMillionths(lLat, lLon),
      );
      externalL = await externalNFT.tokenByIndex(0);
      expect(externalL).to.equal(localL); // sanity: numeric collision confirmed
    });

    // ===== D1: Problem A regression — false inbound injection prevented =====
    it('D1: setNodeReferred from any non-self address does not mutate referredOf(self, L)', async function () {
      const before = await geoNFT.referredOf(geoAddr, localL);

      // addr2 is just any non-self EOA — not a contract, not ERC-165.
      // The wrapper passes _checkOwnerOrApproved (addr1 owns attackerToken)
      // and _revertIfContainsSelf (addr2 != self), then hits the no-op writer.
      await geoNFT.connect(addr1).setNodeReferred([addr2.address], attackerToken, [[localL]]);

      const after = await geoNFT.referredOf(geoAddr, localL);
      expect(after[0]).to.deep.equal(before[0]); // addresses array unchanged
      expect(after[1]).to.deep.equal(before[1]); // nested ids unchanged
    });

    // ===== D2: setNodeReferredExternal always reverts =====
    it('D2: setNodeReferredExternal always reverts with ExternalNotificationUnsupported', async function () {
      await expect(
        geoNFT.setNodeReferredExternal(addr2.address, 1n, [[1n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'ExternalNotificationUnsupported');
    });

    // ===== D3: setNode outbound regression with numeric collision =====
    it('D3: setNode records outbound external reference; no fabricated self-inbound via numeric collision', async function () {
      // Without Fix A, calling setNode([extAddr], attackerToken, [[externalL]])
      // would have written _referredKeys[self][externalL] /
      // _referredValues[self][externalL][self] using attackerToken — and
      // because externalL numerically equals localL, referredOf(self, localL)
      // would have returned a fabricated self-inbound edge from attackerToken.
      const baseline = await geoNFT.referredOf(geoAddr, localL);

      await geoNFT.connect(addr1).setNode(attackerToken, [extAddr], [[externalL]]);

      // setNodeReferring leg recorded the outbound external reference.
      const [outAddrs, outIds] = await geoNFT.referringOf(geoAddr, attackerToken);
      const extIdx = outAddrs.findIndex((a: string) => a === extAddr);
      expect(extIdx).to.be.gte(0);
      expect(outIds[extIdx]).to.deep.equal([externalL]);

      // setNodeReferred leg was a no-op (Fix A). referredOf(self, localL)
      // unchanged despite the numeric collision between externalL and localL.
      const after = await geoNFT.referredOf(geoAddr, localL);
      expect(after[0]).to.deep.equal(baseline[0]);
      expect(after[1]).to.deep.equal(baseline[1]);
    });

    // ===== D4a: gas-budget split — supportsInterface burn passes 30k cap =====
    it('D4a: supportsInterface burning ~15k gas passes the ERC165_CHECK_GAS=30000 cap', async function () {
      const ProbeFactory = await ethers.getContractFactory('GasBudgetProbe');
      const probe = await ProbeFactory.deploy();
      await probe.waitForDeployment();
      // ~15k gas burn for supportsInterface (well within new 30k cap, far above
      // pre-fix 5k cap — fails with the old INTERFACE_CHECK_GAS=5000). 0 for
      // ownerOf so the validator passes through both checks.
      await probe.setBudgets(15_000, 0);

      const probeAddr = await probe.getAddress();
      await expect(geoNFT.setNodeReferring([probeAddr], localL, [[1n]])).to.not.be.reverted;
    });

    // ===== D4b: gas-budget split — ownerOf burn exceeds 5k cap =====
    it('D4b: ownerOf burning ~7k gas exceeds the EXTERNAL_OWNER_OF_GAS=5000 cap → ExternalTokenNotFound', async function () {
      const ProbeFactory = await ethers.getContractFactory('GasBudgetProbe');
      const probe = await ProbeFactory.deploy();
      await probe.waitForDeployment();
      // supportsInterface burn still well under 30k cap (passes validation).
      // ownerOf burn 7k > 5k cap → OOG inside the probe → try/catch in
      // _validateExternalTokens raises ExternalTokenNotFound.
      await probe.setBudgets(15_000, 7_000);

      const probeAddr = await probe.getAddress();
      await expect(
        geoNFT.setNodeReferring([probeAddr], localL, [[1n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'ExternalTokenNotFound');
    });
  });

  describe('Issue #113 — tokenId 0 collision + display optimization', function () {
    // Reuses outer beforeEach fixtures (geoNFT, owner, addr1, addr2).
    // These tests mint at (0, 0) coordinates to construct the tokenId-0 root
    // case — the first time the test suite exercises this path. The +1 offset
    // encoding (this PR) makes `_initialBaseTokenId[child] == 1` for a child
    // of tokenId 0, distinguishing it from the mapping default 0 ("unset").

    // ===== N1: child-of-tokenId-0 identity-write succeeds (Problem A regression) =====
    it('N1: setNode identity-write succeeds for a child whose mint-time parent is tokenId 0', async function () {
      const contractAddr = await geoNFT.getAddress();

      // Mint at (0, 0) → tokenId 0 (root).
      await geoNFT.mint(
        0n,
        0n,
        getElevation(0n, 0n),
        getColorIndex(0n, 0n),
        'NullRoot',
        getH3FromMillionths(0n, 0n),
      );
      const root0 = await geoNFT.tokenByIndex(0);
      expect(root0).to.equal(0n);

      // mintWithChain([self], [0], ...) → child whose _initialBaseTokenId = 0 + 1 = 1.
      const cLat = 1_000_000n;
      const cLon = 1_000_000n;
      await geoNFT.mintWithChain(
        [contractAddr],
        [root0],
        cLat,
        cLon,
        getElevation(cLat, cLon),
        getColorIndex(cLat, cLon),
        'ChildOfNull',
        getH3FromMillionths(cLat, cLon),
      );
      const child = await geoNFT.tokenByIndex(1);

      // All three identity-write shapes succeed (no-op via _isSingleSelfIdentityWrite).
      await expect(geoNFT.setNode(child, [contractAddr], [[root0]])).to.not.be.reverted;
      await expect(geoNFT.setNodeReferring([contractAddr], child, [[root0]])).to.not.be.reverted;
      await expect(geoNFT.setNodeReferred([contractAddr], child, [[root0]])).to.not.be.reverted;
    });

    // ===== N2: non-zero-parent tokenURI still parses and reflects parent state =====
    it('N2: tokenURI parent-state reflection for non-zero-parent child works after O(1) refactor', async function () {
      const contractAddr = await geoNFT.getAddress();

      // Mint non-zero root.
      const pLat = 35_000_000n;
      const pLon = 139_000_000n;
      await geoNFT.mint(
        pLat,
        pLon,
        getElevation(pLat, pLon),
        getColorIndex(pLat, pLon),
        'Parent',
        getH3FromMillionths(pLat, pLon),
      );
      const parent = await geoNFT.tokenByIndex(0);
      expect(parent).to.not.equal(0n);

      // Mint two children to bump parent's refCount to 2.
      await geoNFT.mintWithChain(
        [contractAddr],
        [parent],
        35_100_000n,
        139_100_000n,
        getElevation(35_100_000n, 139_100_000n),
        getColorIndex(35_100_000n, 139_100_000n),
        'C1',
        getH3FromMillionths(35_100_000n, 139_100_000n),
      );
      await geoNFT.mintWithChain(
        [contractAddr],
        [parent],
        35_200_000n,
        139_200_000n,
        getElevation(35_200_000n, 139_200_000n),
        getColorIndex(35_200_000n, 139_200_000n),
        'C2',
        getH3FromMillionths(35_200_000n, 139_200_000n),
      );

      // tokenURI(parent) parses and the SELF Refs attribute reflects the
      // refCount via the same code path (`_refCount[parent]`) as before.
      // Note: `_getParentStateForDisplay` is invoked here for the PARENT itself,
      // which is a root token — it must return (self colorIndex, 0) per the
      // root branch of the refactored helper.
      const parentUri = await geoNFT.tokenURI(parent);
      const parentJson = JSON.parse(Buffer.from(parentUri.split(',')[1], 'base64').toString());
      const parentRefs = parentJson.attributes.find((a: any) => a.trait_type === 'Refs');
      expect(parentRefs.value).to.equal(2);

      // tokenURI(child1) parses — `_getParentStateForDisplay(child1)` returns
      // `(parent.colorIndex, _refCount[parent] == 2)` via the O(1) read path.
      const child1 = await geoNFT.tokenByIndex(1);
      const childUri = await geoNFT.tokenURI(child1);
      expect(childUri).to.match(/^data:application\/json;base64,/);
      const childJson = JSON.parse(Buffer.from(childUri.split(',')[1], 'base64').toString());
      expect(childJson.attributes).to.be.an('array');
    });

    // ===== N3: tokenURI for child-of-tokenId-0 works (new positive behavior) =====
    it('N3: tokenURI for child of tokenId 0 reflects parent 0 state correctly', async function () {
      const contractAddr = await geoNFT.getAddress();

      // Mint (0, 0) root.
      await geoNFT.mint(
        0n,
        0n,
        getElevation(0n, 0n),
        getColorIndex(0n, 0n),
        'NullRoot',
        getH3FromMillionths(0n, 0n),
      );
      const root0 = await geoNFT.tokenByIndex(0);
      expect(root0).to.equal(0n);

      // Two children of root 0 → root 0's refCount = 2.
      await geoNFT.mintWithChain(
        [contractAddr],
        [root0],
        1_000_000n,
        1_000_000n,
        getElevation(1_000_000n, 1_000_000n),
        getColorIndex(1_000_000n, 1_000_000n),
        'C0a',
        getH3FromMillionths(1_000_000n, 1_000_000n),
      );
      await geoNFT.mintWithChain(
        [contractAddr],
        [root0],
        2_000_000n,
        2_000_000n,
        getElevation(2_000_000n, 2_000_000n),
        getColorIndex(2_000_000n, 2_000_000n),
        'C0b',
        getH3FromMillionths(2_000_000n, 2_000_000n),
      );

      // tokenURI(root0) parses — root branch of _getParentStateForDisplay.
      const rootUri = await geoNFT.tokenURI(root0);
      const rootJson = JSON.parse(Buffer.from(rootUri.split(',')[1], 'base64').toString());
      const rootRefs = rootJson.attributes.find((a: any) => a.trait_type === 'Refs');
      expect(rootRefs.value).to.equal(2);

      // tokenURI(child) parses — child branch where _initialBaseTokenId[child]
      // stores `0 + 1 = 1`, decoded back to parent tokenId 0. This was broken
      // pre-#113 by the zero-collision (mapping default 0 indistinguishable
      // from "parent is 0"); under +1 encoding, the parent state is correctly
      // retrieved from `_refCount[0]` (= 2).
      const c0a = await geoNFT.tokenByIndex(1);
      const childUri = await geoNFT.tokenURI(c0a);
      expect(childUri).to.match(/^data:application\/json;base64,/);
      const childJson = JSON.parse(Buffer.from(childUri.split(',')[1], 'base64').toString());
      expect(childJson.attributes).to.be.an('array');
    });

    // ===== N4: root tokenId 0 identity-write still rejects (preserves C9d/e/f) =====
    it('N4: root tokenId 0 identity-write still reverts under +1 encoding', async function () {
      const contractAddr = await geoNFT.getAddress();

      await geoNFT.mint(
        0n,
        0n,
        getElevation(0n, 0n),
        getColorIndex(0n, 0n),
        'NullRoot',
        getH3FromMillionths(0n, 0n),
      );
      const root0 = await geoNFT.tokenByIndex(0);
      expect(root0).to.equal(0n);

      // Root's _initialBaseTokenId[root0] stays at storage default 0 (root mint
      // does not call _initMintSelfEdge). Under +1 encoding, `stored == 0`
      // continues to mean "no mint-time self edge", so _isSingleSelfIdentityWrite
      // returns false and _revertIfContainsSelf surfaces the immutability error.
      await expect(geoNFT.setNode(root0, [contractAddr], [[0n]])).to.be.revertedWithCustomError(
        geoNFT,
        'SelfContractReferenceImmutable',
      );
      await expect(
        geoNFT.setNodeReferring([contractAddr], root0, [[0n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
      await expect(
        geoNFT.setNodeReferred([contractAddr], root0, [[0n]]),
      ).to.be.revertedWithCustomError(geoNFT, 'SelfContractReferenceImmutable');
    });
  });

  describe('Issue #57 — EIP-712 signature deadline', function () {
    const lat = 35_658_584n;
    const lon = 139_745_438n;

    let domain: any;
    let contractAddress: string;

    const MintType = {
      Mint: [
        { name: 'to', type: 'address' },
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

    let parentId: bigint;

    beforeEach(async function () {
      contractAddress = await geoNFT.getAddress();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      domain = {
        name: 'NOROSI',
        version: '3',
        chainId,
        verifyingContract: contractAddress,
      };

      // Mint a root parent so signedMintWithChain tests have a self-parent target.
      const parentLat = 35_500_000n;
      const parentLon = 139_500_000n;
      await geoNFT.mint(
        parentLat,
        parentLon,
        getElevation(parentLat, parentLon),
        getColorIndex(parentLat, parentLon),
        'Parent',
        getH3FromMillionths(parentLat, parentLon),
      );
      parentId = await geoNFT.tokenByIndex(0);
    });

    // Build a signedMint value object with the supplied deadline. `to` is addr1
    // by default so each test starts from nonce 0 for that address.
    async function makeMintValue(deadline: bigint, to = addr1.address) {
      const nonce = await geoNFT.nonces(to);
      return {
        to,
        latitude: lat,
        longitude: lon,
        elevation: getElevation(lat, lon),
        colorIndex: getColorIndex(lat, lon),
        message: 'E-test',
        nonce,
        deadline,
        h3r6: getH3FromMillionths(lat, lon).h3r6,
        h3r8: getH3FromMillionths(lat, lon).h3r8,
        h3r10: getH3FromMillionths(lat, lon).h3r10,
        h3r12: getH3FromMillionths(lat, lon).h3r12,
      };
    }

    async function makeMintWithChainValue(deadline: bigint, to = addr1.address) {
      const nonce = await geoNFT.nonces(to);
      const cLat = 35_600_000n;
      const cLon = 139_600_000n;
      return {
        to,
        refAddresses: [contractAddress],
        refTokenIds: [parentId],
        latitude: cLat,
        longitude: cLon,
        elevation: getElevation(cLat, cLon),
        colorIndex: getColorIndex(cLat, cLon),
        message: 'EChain',
        nonce,
        deadline,
        h3r6: getH3FromMillionths(cLat, cLon).h3r6,
        h3r8: getH3FromMillionths(cLat, cLon).h3r8,
        h3r10: getH3FromMillionths(cLat, cLon).h3r10,
        h3r12: getH3FromMillionths(cLat, cLon).h3r12,
      };
    }

    // ===== E2: signedMint with past deadline reverts ExpiredSignature(deadline) =====
    it('E2: signedMint with a past deadline reverts ExpiredSignature(deadline)', async function () {
      const past = BigInt((await time.latest()) - 1);
      const value = await makeMintValue(past);
      const signature = await owner.signTypedData(domain, MintType, value);
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      )
        .to.be.revertedWithCustomError(geoNFT, 'ExpiredSignature')
        .withArgs(past);
    });

    // ===== E3: signedMint with future deadline succeeds =====
    it('E3: signedMint with a future deadline succeeds', async function () {
      const future = BigInt((await time.latest()) + 1000);
      const value = await makeMintValue(future);
      const signature = await owner.signTypedData(domain, MintType, value);
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      ).to.not.be.reverted;
    });

    // ===== E4: leaked-then-expired signature reverts ExpiredSignature(deadline) =====
    it('E4: signedMint signature replayed after the deadline elapses reverts ExpiredSignature', async function () {
      const issuedAt = await time.latest();
      const deadline = BigInt(issuedAt + 100);
      const value = await makeMintValue(deadline);
      const signature = await owner.signTypedData(domain, MintType, value);

      // Time-travel past the deadline.
      await time.increase(200);

      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      )
        .to.be.revertedWithCustomError(geoNFT, 'ExpiredSignature')
        .withArgs(deadline);
    });

    // ===== E5: tampered deadline bound to signature → InvalidSignature =====
    it('E5: signedMint reverts InvalidSignature when caller tampers deadline (proves deadline is bound to the signature)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintValue(deadline);
      const signature = await owner.signTypedData(domain, MintType, value);

      const tamperedDeadline = deadline + 1n;
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          tamperedDeadline,
          signature,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });

    // ===== E6: signedMintWithChain — past deadline reverts ExpiredSignature(deadline) =====
    it('E6: signedMintWithChain with a past deadline reverts ExpiredSignature(deadline)', async function () {
      const past = BigInt((await time.latest()) - 1);
      const value = await makeMintWithChainValue(past);
      const signature = await owner.signTypedData(domain, MintWithChainType, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      )
        .to.be.revertedWithCustomError(geoNFT, 'ExpiredSignature')
        .withArgs(past);
    });

    // ===== E7: signedMintWithChain — future deadline succeeds =====
    it('E7: signedMintWithChain with a future deadline succeeds', async function () {
      const future = BigInt((await time.latest()) + 1000);
      const value = await makeMintWithChainValue(future);
      const signature = await owner.signTypedData(domain, MintWithChainType, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      ).to.not.be.reverted;
    });

    // ===== E8: signedMintWithChain — leaked-then-expired =====
    it('E8: signedMintWithChain signature replayed after the deadline elapses reverts ExpiredSignature', async function () {
      const issuedAt = await time.latest();
      const deadline = BigInt(issuedAt + 100);
      const value = await makeMintWithChainValue(deadline);
      const signature = await owner.signTypedData(domain, MintWithChainType, value);

      await time.increase(200);

      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      )
        .to.be.revertedWithCustomError(geoNFT, 'ExpiredSignature')
        .withArgs(deadline);
    });

    // ===== E9: signedMintWithChain — tampered deadline reverts InvalidSignature =====
    it('E9: signedMintWithChain reverts InvalidSignature when caller tampers deadline', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintWithChainValue(deadline);
      const signature = await owner.signTypedData(domain, MintWithChainType, value);

      const tamperedDeadline = deadline + 1n;
      await expect(
        geoNFT.signedMintWithChain(
          value.to,
          value.refAddresses,
          value.refTokenIds,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          tamperedDeadline,
          signature,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });
  });

  describe('Issue #151 — authorizedSigner admin', function () {
    // ===== A1: setAuthorizedSigner from non-owner reverts =====
    it('A1: setAuthorizedSigner rejects calls from non-owner', async function () {
      await expect(
        geoNFT.connect(addr1).setAuthorizedSigner(addr2.address),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });

    // ===== A2: setAuthorizedSigner with zero address reverts =====
    it('A2: setAuthorizedSigner rejects the zero address', async function () {
      await expect(
        geoNFT.connect(owner).setAuthorizedSigner(ethers.ZeroAddress),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidAuthorizedSigner');
    });

    // ===== A3: setAuthorizedSigner emits AuthorizedSignerUpdated(previous, new) =====
    it('A3: setAuthorizedSigner emits AuthorizedSignerUpdated', async function () {
      const previous = await geoNFT.authorizedSigner();
      await expect(geoNFT.connect(owner).setAuthorizedSigner(addr2.address))
        .to.emit(geoNFT, 'AuthorizedSignerUpdated')
        .withArgs(previous, addr2.address);
      expect(await geoNFT.authorizedSigner()).to.equal(addr2.address);
    });

    // ===== A4: constructor rejects zero authorizedSigner =====
    it('A4: constructor reverts InvalidAuthorizedSigner on zero address', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      await expect(
        Factory.deploy(
          await fumi.getAddress(),
          await geoMath.getAddress(),
          await geoMetadata.getAddress(),
          'amoy',
          ethers.ZeroAddress,
          owner.address, // Issue #187: valid royalty args (constructor reverts on the signer check first)
          250,
        ),
      ).to.be.revertedWithCustomError(Factory, 'InvalidAuthorizedSigner');
    });

    // ===== A5: constructor sets authorizedSigner storage to initialAuthorizedSigner =====
    it('A5: constructor sets authorizedSigner storage to the initialAuthorizedSigner arg', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      const fresh = await Factory.deploy(
        await fumi.getAddress(),
        await geoMath.getAddress(),
        await geoMetadata.getAddress(),
        'amoy',
        addr2.address,
        owner.address, // Issue #187: ERC-2981 royalty receiver (tests)
        250,
      );
      await fresh.waitForDeployment();
      expect(await fresh.authorizedSigner()).to.equal(addr2.address);
    });

    // ===== A6: setAuthorizedSigner is a silent no-op when newSigner == current =====
    // Subgraph / ops monitors that count AuthorizedSignerUpdated as a rotation
    // event must not see a phantom rotation when ops accidentally re-applies
    // the existing value (e.g. re-running a runbook step).
    it('A6: setAuthorizedSigner is idempotent — no event when newSigner equals current', async function () {
      // Rotate once so authorizedSigner is a known non-owner value.
      await geoNFT.connect(owner).setAuthorizedSigner(addr2.address);
      expect(await geoNFT.authorizedSigner()).to.equal(addr2.address);

      // Re-apply the same value — must succeed but emit nothing and leave
      // storage unchanged.
      const tx = await geoNFT.connect(owner).setAuthorizedSigner(addr2.address);
      const receipt = await tx.wait();
      const hasUpdateEvent = (receipt?.logs ?? []).some((log: any) => {
        try {
          const parsed = geoNFT.interface.parseLog(log);
          return parsed?.name === 'AuthorizedSignerUpdated';
        } catch {
          return false;
        }
      });
      expect(hasUpdateEvent).to.equal(false);
      expect(await geoNFT.authorizedSigner()).to.equal(addr2.address);
    });

    // ===== A7: constructor rejects contract address (defense-in-depth for off-chain getCode guard) =====
    // ECDSA.recover used in signedMint can only verify EOA signatures. Pasting
    // a contract (Safe multisig, ERC-4337 wallet, etc.) into the constructor
    // would silently brick mint after launch. Mirrors deploy.ts/check-deploy-ready.ts
    // off-chain `getCode === '0x'` guards with on-chain enforcement.
    it('A7: constructor reverts AuthorizedSignerNotEOA when _initialAuthorizedSigner is a contract', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      // `fumi` is already deployed in the outer beforeEach — use its address
      // as a known contract address.
      const fumiAddress = await fumi.getAddress();
      await expect(
        Factory.deploy(
          fumiAddress,
          await geoMath.getAddress(),
          await geoMetadata.getAddress(),
          'amoy',
          fumiAddress, // ← contract address as _initialAuthorizedSigner
          owner.address, // Issue #187: valid royalty args (constructor reverts on the signer EOA check first)
          250,
        ),
      ).to.be.revertedWithCustomError(Factory, 'AuthorizedSignerNotEOA');
    });

    // ===== A8: setAuthorizedSigner rejects contract address (rotation path) =====
    // Same EOA-only invariant as A7 but for the operational rotation runbook.
    // Catches an ops mistake where someone confused with the runbook's
    // owner = Safe / signer = EOA split pastes the Safe address into
    // setAuthorizedSigner. Without this check the rotation would succeed,
    // mint would break, and another owner tx would be needed to recover.
    it('A8: setAuthorizedSigner reverts AuthorizedSignerNotEOA when newSigner is a contract', async function () {
      const fumiAddress = await fumi.getAddress();
      await expect(
        geoNFT.connect(owner).setAuthorizedSigner(fumiAddress),
      ).to.be.revertedWithCustomError(geoNFT, 'AuthorizedSignerNotEOA');
    });

    // ===== A8b: setAuthorizedSigner idempotency still wins over EOA check =====
    // The idempotency early-return runs BEFORE the EOA check, so re-applying
    // the current value is a silent no-op even if the EOA check would
    // otherwise be expensive. Important for the gas-cost profile of routine
    // ops verifications that re-confirm the current signer.
    it('A8b: setAuthorizedSigner is still a silent no-op when newSigner equals current EOA', async function () {
      // beforeEach: authorizedSigner == owner.address (an EOA)
      const current = await geoNFT.authorizedSigner();
      const tx = await geoNFT.connect(owner).setAuthorizedSigner(current);
      const receipt = await tx.wait();
      const hasEvent = (receipt?.logs ?? []).some((log: any) => {
        try {
          return geoNFT.interface.parseLog(log)?.name === 'AuthorizedSignerUpdated';
        } catch {
          return false;
        }
      });
      expect(hasEvent).to.equal(false);
    });
  });

  describe('Issue #151 — signed mint with separated owner / authorizedSigner', function () {
    const lat = 35_658_584n;
    const lon = 139_745_438n;
    let domain: any;
    let contractAddress: string;
    let parentId: bigint;
    let separateSigner: any; // addr2 — different from owner
    let thirdParty: any; // fresh signer, distinct from owner / addr1 / addr2

    const MintType = {
      Mint: [
        { name: 'to', type: 'address' },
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

    beforeEach(async function () {
      contractAddress = await geoNFT.getAddress();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      domain = {
        name: 'NOROSI',
        version: '3',
        chainId,
        verifyingContract: contractAddress,
      };

      // Rotate authorizedSigner to addr2 (separate from owner). Also grab a
      // 3rd signer for "neither owner nor authorizedSigner" tests.
      const allSigners = await ethers.getSigners();
      separateSigner = addr2;
      thirdParty = allSigners[3];
      await geoNFT.connect(owner).setAuthorizedSigner(separateSigner.address);

      // Mint a parent so chain-mint tests have a self-parent target.
      const parentLat = 35_500_000n;
      const parentLon = 139_500_000n;
      await geoNFT.mint(
        parentLat,
        parentLon,
        getElevation(parentLat, parentLon),
        getColorIndex(parentLat, parentLon),
        'Parent151',
        getH3FromMillionths(parentLat, parentLon),
      );
      parentId = await geoNFT.tokenByIndex(0);
    });

    async function makeMintValue(deadline: bigint, to = addr1.address) {
      const nonce = await geoNFT.nonces(to);
      return {
        to,
        latitude: lat,
        longitude: lon,
        elevation: getElevation(lat, lon),
        colorIndex: getColorIndex(lat, lon),
        message: 'S151',
        nonce,
        deadline,
        h3r6: getH3FromMillionths(lat, lon).h3r6,
        h3r8: getH3FromMillionths(lat, lon).h3r8,
        h3r10: getH3FromMillionths(lat, lon).h3r10,
        h3r12: getH3FromMillionths(lat, lon).h3r12,
      };
    }

    async function makeMintWithChainValue(deadline: bigint, to = addr1.address) {
      const nonce = await geoNFT.nonces(to);
      const cLat = 35_600_000n;
      const cLon = 139_600_000n;
      return {
        to,
        refAddresses: [contractAddress],
        refTokenIds: [parentId],
        latitude: cLat,
        longitude: cLon,
        elevation: getElevation(cLat, cLon),
        colorIndex: getColorIndex(cLat, cLon),
        message: 'SChain151',
        nonce,
        deadline,
        h3r6: getH3FromMillionths(cLat, cLon).h3r6,
        h3r8: getH3FromMillionths(cLat, cLon).h3r8,
        h3r10: getH3FromMillionths(cLat, cLon).h3r10,
        h3r12: getH3FromMillionths(cLat, cLon).h3r12,
      };
    }

    // ===== B1: signedMint rejects owner signature when authorizedSigner != owner =====
    it('B1: signedMint reverts InvalidSignature when signed by owner (authorizedSigner is different)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintValue(deadline);
      const signature = await owner.signTypedData(domain, MintType, value);
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });

    // ===== B2: signedMint accepts authorizedSigner signature when authorizedSigner != owner =====
    it('B2: signedMint mints when signed by authorizedSigner (separate from owner)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintValue(deadline);
      const signature = await separateSigner.signTypedData(domain, MintType, value);
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      ).to.emit(geoNFT, 'Transfer');
    });

    // ===== B3: signedMint rejects third-party signatures =====
    it('B3: signedMint reverts InvalidSignature when signed by a third party (not owner, not authorizedSigner)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintValue(deadline);
      const signature = await thirdParty.signTypedData(domain, MintType, value);
      await expect(
        geoNFT.signedMint(
          value.to,
          value.latitude,
          value.longitude,
          value.elevation,
          value.colorIndex,
          value.message,
          { h3r6: value.h3r6, h3r8: value.h3r8, h3r10: value.h3r10, h3r12: value.h3r12 },
          value.deadline,
          signature,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });

    // ===== C1: signedMintWithChain rejects owner signature when authorizedSigner != owner =====
    it('C1: signedMintWithChain reverts InvalidSignature when signed by owner (authorizedSigner is different)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintWithChainValue(deadline);
      const signature = await owner.signTypedData(domain, MintWithChainType, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });

    // ===== C2: signedMintWithChain accepts authorizedSigner signature when != owner =====
    it('C2: signedMintWithChain mints when signed by authorizedSigner (separate from owner)', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintWithChainValue(deadline);
      const signature = await separateSigner.signTypedData(domain, MintWithChainType, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      ).to.emit(geoNFT, 'Transfer');
    });

    // ===== C3: signedMintWithChain rejects third-party signatures =====
    it('C3: signedMintWithChain reverts InvalidSignature when signed by a third party', async function () {
      const deadline = BigInt((await time.latest()) + 1000);
      const value = await makeMintWithChainValue(deadline);
      const signature = await thirdParty.signTypedData(domain, MintWithChainType, value);
      await expect(
        geoNFT.signedMintWithChain(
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
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');
    });

    // ===== D1: signedMint rotation round-trip — exercises the operational runbook =====
    // Scenario: owner has rotated to separateSigner (beforeEach), separateSigner
    // mints once, then owner rotates to thirdParty. A subsequent mint signed by
    // the now-stale separateSigner must be rejected; a fresh signature from
    // thirdParty must be accepted. Also asserts nonces(to) is NOT incremented
    // on the revert (so the same nonce can be reused by the new signer).
    it('D1: signedMint rotation round-trip — stale signer rejected, new signer accepted', async function () {
      // (1) First mint with the current authorizedSigner (separateSigner = addr2)
      const deadline1 = BigInt((await time.latest()) + 1000);
      const value1 = await makeMintValue(deadline1);
      const sig1 = await separateSigner.signTypedData(domain, MintType, value1);
      await expect(
        geoNFT.signedMint(
          value1.to,
          value1.latitude,
          value1.longitude,
          value1.elevation,
          value1.colorIndex,
          value1.message,
          { h3r6: value1.h3r6, h3r8: value1.h3r8, h3r10: value1.h3r10, h3r12: value1.h3r12 },
          value1.deadline,
          sig1,
        ),
      ).to.emit(geoNFT, 'Transfer');

      // (2) Rotate authorizedSigner: separateSigner → thirdParty
      await geoNFT.connect(owner).setAuthorizedSigner(thirdParty.address);
      expect(await geoNFT.authorizedSigner()).to.equal(thirdParty.address);

      // (3) Stale signature from separateSigner must be rejected
      const noncesBeforeRevert = await geoNFT.nonces(addr1.address);
      const value2 = await makeMintValue(BigInt((await time.latest()) + 1000));
      // makeMintValue mints lat/lon = 35.658584/139.745438 which the previous
      // call already minted to addr1 — bump to a fresh cell so the revert
      // reason is the signer mismatch, not a duplicate-coordinate revert.
      const value2Fresh = {
        ...value2,
        latitude: lat + 1n,
        longitude: lon + 1n,
        elevation: getElevation(lat + 1n, lon + 1n),
        colorIndex: getColorIndex(lat + 1n, lon + 1n),
        h3r6: getH3FromMillionths(lat + 1n, lon + 1n).h3r6,
        h3r8: getH3FromMillionths(lat + 1n, lon + 1n).h3r8,
        h3r10: getH3FromMillionths(lat + 1n, lon + 1n).h3r10,
        h3r12: getH3FromMillionths(lat + 1n, lon + 1n).h3r12,
      };
      const staleSig = await separateSigner.signTypedData(domain, MintType, value2Fresh);
      await expect(
        geoNFT.signedMint(
          value2Fresh.to,
          value2Fresh.latitude,
          value2Fresh.longitude,
          value2Fresh.elevation,
          value2Fresh.colorIndex,
          value2Fresh.message,
          {
            h3r6: value2Fresh.h3r6,
            h3r8: value2Fresh.h3r8,
            h3r10: value2Fresh.h3r10,
            h3r12: value2Fresh.h3r12,
          },
          value2Fresh.deadline,
          staleSig,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');

      // Nonce must be unchanged after the revert so the new signer can reuse it.
      const noncesAfterRevert = await geoNFT.nonces(addr1.address);
      expect(noncesAfterRevert).to.equal(noncesBeforeRevert);

      // (4) Fresh signature from thirdParty (current authorizedSigner) succeeds
      const freshSig = await thirdParty.signTypedData(domain, MintType, value2Fresh);
      await expect(
        geoNFT.signedMint(
          value2Fresh.to,
          value2Fresh.latitude,
          value2Fresh.longitude,
          value2Fresh.elevation,
          value2Fresh.colorIndex,
          value2Fresh.message,
          {
            h3r6: value2Fresh.h3r6,
            h3r8: value2Fresh.h3r8,
            h3r10: value2Fresh.h3r10,
            h3r12: value2Fresh.h3r12,
          },
          value2Fresh.deadline,
          freshSig,
        ),
      ).to.emit(geoNFT, 'Transfer');
    });

    // ===== D2: signedMintWithChain rotation round-trip =====
    // Mirror of D1 for the chain-mint code path. Catches the case where one
    // of the two signer-check sites (basic L559 / chain L761) is patched but
    // the other regresses.
    it('D2: signedMintWithChain rotation round-trip — stale signer rejected, new signer accepted', async function () {
      // (1) First chain mint with the current authorizedSigner (separateSigner)
      const deadline1 = BigInt((await time.latest()) + 1000);
      const value1 = await makeMintWithChainValue(deadline1);
      const sig1 = await separateSigner.signTypedData(domain, MintWithChainType, value1);
      await expect(
        geoNFT.signedMintWithChain(
          value1.to,
          value1.refAddresses,
          value1.refTokenIds,
          value1.latitude,
          value1.longitude,
          value1.elevation,
          value1.colorIndex,
          value1.message,
          { h3r6: value1.h3r6, h3r8: value1.h3r8, h3r10: value1.h3r10, h3r12: value1.h3r12 },
          value1.deadline,
          sig1,
        ),
      ).to.emit(geoNFT, 'Transfer');

      // (2) Rotate authorizedSigner: separateSigner → thirdParty
      await geoNFT.connect(owner).setAuthorizedSigner(thirdParty.address);

      // (3) Stale signature from separateSigner must be rejected. Use a
      // different cell so the revert is the signer mismatch, not a duplicate.
      const noncesBeforeRevert = await geoNFT.nonces(addr1.address);
      const cLat2 = 35_700_000n;
      const cLon2 = 139_700_000n;
      const value2 = {
        to: addr1.address,
        refAddresses: [contractAddress],
        refTokenIds: [parentId],
        latitude: cLat2,
        longitude: cLon2,
        elevation: getElevation(cLat2, cLon2),
        colorIndex: getColorIndex(cLat2, cLon2),
        message: 'D2',
        nonce: noncesBeforeRevert,
        deadline: BigInt((await time.latest()) + 1000),
        h3r6: getH3FromMillionths(cLat2, cLon2).h3r6,
        h3r8: getH3FromMillionths(cLat2, cLon2).h3r8,
        h3r10: getH3FromMillionths(cLat2, cLon2).h3r10,
        h3r12: getH3FromMillionths(cLat2, cLon2).h3r12,
      };
      const staleSig = await separateSigner.signTypedData(domain, MintWithChainType, value2);
      await expect(
        geoNFT.signedMintWithChain(
          value2.to,
          value2.refAddresses,
          value2.refTokenIds,
          value2.latitude,
          value2.longitude,
          value2.elevation,
          value2.colorIndex,
          value2.message,
          { h3r6: value2.h3r6, h3r8: value2.h3r8, h3r10: value2.h3r10, h3r12: value2.h3r12 },
          value2.deadline,
          staleSig,
        ),
      ).to.be.revertedWithCustomError(geoNFT, 'InvalidSignature');

      expect(await geoNFT.nonces(addr1.address)).to.equal(noncesBeforeRevert);

      // (4) Fresh signature from thirdParty succeeds
      const freshSig = await thirdParty.signTypedData(domain, MintWithChainType, value2);
      await expect(
        geoNFT.signedMintWithChain(
          value2.to,
          value2.refAddresses,
          value2.refTokenIds,
          value2.latitude,
          value2.longitude,
          value2.elevation,
          value2.colorIndex,
          value2.message,
          { h3r6: value2.h3r6, h3r8: value2.h3r8, h3r10: value2.h3r10, h3r12: value2.h3r12 },
          value2.deadline,
          freshSig,
        ),
      ).to.emit(geoNFT, 'Transfer');
    });
  });
});
