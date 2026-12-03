import fs from 'fs';
import path from 'path';
import { expect } from 'chai';
import { ethers } from 'hardhat';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type { Fumi, DateTime, NOROSIIcons } from '../typechain-types';
import { assertWellFormedXml, messageCells } from './helpers/xml';

/**
 * tokenSVG for a message given as raw bytes. ethers only encodes well-formed strings, so the
 * call is encoded with `bytes` in place of `string` (same ABI encoding). Returned as Latin-1:
 * one character per byte, whatever the bytes are.
 */
async function tokenSvgForRawMessage(
  fumi: Fumi,
  params: Record<string, unknown> & { message: Buffer },
): Promise<string> {
  const real = fumi.interface.getFunction('tokenSVG')!;
  const fragment = JSON.parse(real.format('json'));
  fragment.inputs[0].components.find((c: { name: string }) => c.name === 'message').type = 'bytes';
  fragment.outputs[0].type = 'bytes';
  const asBytes = new ethers.Interface([fragment]);
  const data = real.selector + asBytes.encodeFunctionData('tokenSVG', [params]).slice(10);
  const returned = await ethers.provider.call({ to: await fumi.getAddress(), data });
  const [raw] = asBytes.decodeFunctionResult('tokenSVG', returned);
  return Buffer.from(raw.slice(2), 'hex').toString('latin1');
}

describe('Fumi Contract', () => {
  let fumi: Fumi;
  let dateTime: DateTime;
  let norosiIcons: NOROSIIcons;
  let owner: HardhatEthersSigner;
  let addr1: HardhatEthersSigner;

  beforeEach(async () => {
    [owner, addr1] = await ethers.getSigners();

    // Deploy DateTime library first
    const DateTimeFactory = await ethers.getContractFactory('DateTime');
    dateTime = await DateTimeFactory.deploy();
    await dateTime.waitForDeployment();

    // Deploy NOROSIIcons
    const NOROSIIconsFactory = await ethers.getContractFactory('NOROSIIcons');
    norosiIcons = await NOROSIIconsFactory.deploy();
    await norosiIcons.waitForDeployment();

    // Deploy Fumi with DateTime and NOROSIIcons addresses
    const FumiFactory = await ethers.getContractFactory('Fumi');
    fumi = await FumiFactory.deploy(await dateTime.getAddress(), await norosiIcons.getAddress());
    await fumi.waitForDeployment();
  });

  describe('Deployment', () => {
    it('Should deploy successfully with DateTime address', async () => {
      expect(await fumi.getAddress()).to.be.properAddress;
    });

    it('Should have a valid contract address', async () => {
      const address = await fumi.getAddress();
      expect(address).to.not.equal(ethers.ZeroAddress);
    });
  });

  describe('Weather Color Functions', () => {
    it('Should return correct color bytes for color index 0', async () => {
      const colorBytes = await fumi.getColorBytes(0);
      expect(colorBytes).to.equal('0xf3a0b6');
    });

    it('Should return correct color bytes for color index 5', async () => {
      const colorBytes = await fumi.getColorBytes(5);
      expect(colorBytes).to.equal('0xb8b3fb');
    });

    it('Should return correct color bytes for color index 13', async () => {
      const colorBytes = await fumi.getColorBytes(13);
      expect(colorBytes).to.equal('0xb2b2b2');
    });

    it('Should revert for invalid color index >= 14', async () => {
      await expect(fumi.getColorBytes(14)).to.be.revertedWithCustomError(
        fumi,
        'InvalidColorIndexValue',
      );
    });

    it('Should revert for color index 15', async () => {
      await expect(fumi.getColorBytes(15)).to.be.revertedWithCustomError(
        fumi,
        'InvalidColorIndexValue',
      );
    });

    it('Should convert bytes3 to hex string correctly', async () => {
      const testColor = '0xf3a0b6';
      const hexString = await fumi.toHexString(testColor);
      expect(hexString).to.equal('F3A0B6');
    });

    it('Should convert bytes3 to hex string for black', async () => {
      const blackColor = '0x000000';
      const hexString = await fumi.toHexString(blackColor);
      expect(hexString).to.equal('000000');
    });

    it('Should convert bytes3 to hex string for white', async () => {
      const whiteColor = '0xffffff';
      const hexString = await fumi.toHexString(whiteColor);
      expect(hexString).to.equal('FFFFFF');
    });
  });

  // An English date (MAY, JUNE and JULY in full; the other months abbreviated with a period,
  // SEPT. for September) followed by the time in UTC.
  describe('Timestamp Formatting', () => {
    const at = (y: number, m: number, d: number, h: number, min: number) =>
      Date.UTC(y, m - 1, d, h, min) / 1000;

    it('Should format timestamp correctly - November example', async () => {
      // 1732980720 = 2024-11-30 15:32 UTC
      expect(await fumi.formatTimestamp(1732980720)).to.equal('NOV. 30, 2024 15:32 UTC');
    });

    it('Should format timestamp correctly - June example', async () => {
      // 1719759120 = 2024-06-30 14:52 UTC
      expect(await fumi.formatTimestamp(1719759120)).to.equal('JUNE 30, 2024 14:52 UTC');
    });

    it('Should write MAY, JUNE and JULY in full and abbreviate the other months (SEPT.)', async () => {
      const names = [
        'JAN.',
        'FEB.',
        'MAR.',
        'APR.',
        'MAY',
        'JUNE',
        'JULY',
        'AUG.',
        'SEPT.',
        'OCT.',
        'NOV.',
        'DEC.',
      ];
      for (let m = 1; m <= 12; m++) {
        expect(await fumi.formatTimestamp(at(2026, m, 9, 5, 39))).to.equal(
          `${names[m - 1]} 9, 2026 05:39 UTC`,
        );
      }
    });

    it('Should drop the leading zero of the day but keep two digits for the time', async () => {
      expect(await fumi.formatTimestamp(at(2024, 1, 5, 3, 7))).to.equal('JAN. 5, 2024 03:07 UTC');
      expect(await fumi.formatTimestamp(at(2026, 12, 31, 23, 59))).to.equal(
        'DEC. 31, 2026 23:59 UTC',
      );
    });
  });

  describe('SVG Generation', () => {
    it('Should generate valid SVG string', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Hello World',
        generation: 1,
        treeIndex: 0,
        refCountValue: 5,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.be.a('string');
      expect(svg.length).to.be.greaterThan(0);
    });

    it('Should start with SVG tag', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.match(/^<svg/);
    });

    it('Should end with closing SVG tag', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.match(/<\/svg>$/);
    });

    it('Should contain expected SVG elements', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('<style>');
      expect(svg).to.include('<defs>');
      expect(svg).to.include('<path');
      expect(svg).to.include('<text');
      expect(svg).to.include('linearGradient');
    });

    it('Should have SVG size in reasonable range (9-18KB)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      const sizeInBytes = Buffer.byteLength(svg, 'utf8');
      expect(sizeInBytes).to.be.greaterThan(9000); // > 9KB
      expect(sizeInBytes).to.be.lessThan(18000); // < 18KB
    });

    it('Should include color gradient colors in SVG', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 5,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // ColorIndex 0 = F3A0B6, ColorIndex 5 = B8B3FB
      expect(svg).to.include('F3A0B6');
      expect(svg).to.include('B8B3FB');
    });

    it('Should include message text in SVG', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Custom Message',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(messageCells(svg)).to.equal('Custom·Message');
    });

    it('escapes the message itself — the caller passes it as stored (Issue #56)', async () => {
      // V1's Fumi embedded the string verbatim and relied on every caller to escape it.
      // Fumi now lays the message out cell by cell and escapes each character, so a renderer
      // cannot forget to: `<` can never open a tag inside the image.
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'A<B>C&D"\'',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      for (const escaped of ['&lt;', '&gt;', '&amp;', '&quot;', '&#39;']) {
        expect(svg).to.include(`>${escaped}</tspan>`);
      }
      expect(messageCells(svg)).to.equal('A<B>C&D"\'');
    });

    it('malformed UTF-8 cannot leave a markup character un-escaped', async () => {
      // A lead byte announces more bytes than follow, or a continuation byte stands alone —
      // each directly before `<`, `&`, `"`, `'`, `>`.
      const malformed = Buffer.from([
        0xc3, 0x3c, 0xe3, 0x81, 0x26, 0xf0, 0x9f, 0x22, 0x80, 0x27, 0xf0, 0x3e, 0xe3,
      ]);
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: malformed,
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };
      const svg = await tokenSvgForRawMessage(fumi, params);

      const text = /<text text-anchor="middle">(.*?)<\/text>/s.exec(svg)![1];
      // Nothing but cells, and inside a cell no markup character that is not an entity.
      expect(text).to.match(
        /^(<tspan x="\d+" y="\d+">([^<>"'&]|&(amp|lt|gt|quot|#39);)+<\/tspan>)+$/,
      );
      for (const escaped of ['&lt;', '&amp;', '&quot;', '&#39;', '&gt;']) {
        expect(text).to.include(escaped);
      }
    });

    it('malformed UTF-8 does not need more cells than the 54 code points the NFT counted', async () => {
      // GeoRelationalNFT counts a lead byte and the bytes it announces as ONE code point, so
      // 54 × (E3 'A' 'a') is accepted as 54. Laid out any other way it would need 162 cells
      // and two thirds of the stored letters would be missing from the image.
      const malformed = Buffer.concat(
        Array.from({ length: 54 }, () => Buffer.from([0xe3, 0x41, 0x61])),
      );
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: malformed,
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };
      const svg = await tokenSvgForRawMessage(fumi, params);
      const text = /<text text-anchor="middle">(.*?)<\/text>/s.exec(svg)![1];
      expect(text.match(/<tspan /g)).to.have.lengthOf(54);
      // Every stored byte is in the image, three to a cell (0xE3 read as Latin-1 here).
      expect(text.replace(/<[^>]*>/g, '')).to.equal(`${String.fromCharCode(0xe3)}Aa`.repeat(54));
    });

    it('a Fumi wired to something that is not the DateTime contract fails instead of printing a raw number', async () => {
      const wrong = await (
        await ethers.getContractFactory('Fumi')
      ).deploy(await norosiIcons.getAddress(), await norosiIcons.getAddress());
      await expect(wrong.formatTimestamp(1732980720n)).to.be.reverted;
      await expect(
        wrong.tokenSVG({
          tokenId: 1n,
          colorIndex: 0,
          referenceColorIndex: 1,
          totalDistance: 100n,
          createdTimestamp: 1732980720n,
          message: 'x',
          generation: 1,
          treeIndex: 0,
          refCountValue: 1,
          parentRefCount: 0,
          tree: 0,
        }),
      ).to.be.reverted;
    });

    it('Should include formatted timestamp in SVG', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('NOV. 30, 2024 15:32 UTC');
      // A renderer with none of the named fonts (an image converter) still draws a sans-serif.
      expect(svg).to.include('Arial,sans-serif;');
    });

    it('Should include tree index number padded to 3 digits', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 5,
        treeIndex: 42,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('#042');
    });

    it('Should include refCountValue padded to 3 digits', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 7,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('007');
    });

    it('Should include totalDistance in km', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 12345n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('12.3km');
    });

    it('Should revert when colorIndex > 13', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 14,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      await expect(fumi.tokenSVG(params))
        .to.be.revertedWithCustomError(fumi, 'InvalidColorIndexValue')
        .withArgs(14);
    });

    it('Should revert when referenceWeather > 13', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 14,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      await expect(fumi.tokenSVG(params))
        .to.be.revertedWithCustomError(fumi, 'InvalidReferenceColorIndexValue')
        .withArgs(14);
    });

    it('Should generate different SVGs for different tokenIds', async () => {
      const params1 = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const params2 = {
        ...params1,
        tokenId: 2n,
      };

      const svg1 = await fumi.tokenSVG(params1);
      const svg2 = await fumi.tokenSVG(params2);

      // SVGs should be different due to different wave patterns
      expect(svg1).to.not.equal(svg2);
    });

    it('Should handle zero refCountValue (transparent top)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 0n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 0, // Not referenced by anyone
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('0.0km');
      // When refCountValue is 0, stop-opacity should be "0" (transparent top)
      expect(svg).to.include('stop-opacity="0"');
    });

    it('Should handle non-zero refCountValue (opaque top)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1, // Referenced by at least one token
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // When refCountValue > 0, stop-opacity should be "1" (opaque top)
      expect(svg).to.include('stop-opacity="1"');
    });

    it('Should contain filter effects', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('feGaussianBlur');
      expect(svg).to.include('feComponentTransfer');
      expect(svg).to.include('feFlood');
      expect(svg).to.include('feTile');
      expect(svg).to.include('feComposite');
      expect(svg).to.include('feMorphology');
      expect(svg).to.include('feBlend');
    });

    it('Should contain animation attributes', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // The wave paths create the animation effect
      expect(svg).to.include('stroke-linecap');
      expect(svg).to.include('filter=');
    });

    it('Should contain CSS animation keyframes for main waves', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Should contain riseMain keyframe with correct offset (456px)
      expect(svg).to.include('@keyframes riseMain');
      expect(svg).to.include('stroke-dashoffset:456');
    });

    it('Should contain CSS animation keyframes for parent waves', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 5, // Need parent waves
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Should contain riseParent keyframe with correct offset (228px)
      expect(svg).to.include('@keyframes riseParent');
      expect(svg).to.include('stroke-dashoffset:228');
    });

    it('Should contain correct stroke-dasharray pattern (41 16)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Should use 41 16 dash pattern for seamless looping
      expect(svg).to.include('stroke-dasharray:41 16');
    });

    it('Should contain correct animation timing for main waves', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Main waves should animate with 8s duration
      expect(svg).to.include('animation:riseMain 8s linear infinite');
    });

    it('Should contain correct animation timing for parent waves', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 5, // Need parent waves
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Parent waves should animate with 10s duration and 0.85 opacity
      expect(svg).to.include('animation:riseParent 10s linear infinite');
      expect(svg).to.include('opacity:.85');
    });

    it('Should NOT contain individual stroke-dashoffset in path style attributes', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Individual path elements should NOT have stroke-dashoffset in style attribute
      // CSS animation handles this globally
      expect(svg).to.not.match(/<path[^>]*style="[^"]*stroke-dashoffset:/);
    });

    it('Should start main wave paths from y=-20 (outside viewport)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Main wave paths should start at y=-20 to prevent flickering
      // x coordinate varies by tokenId, but y should be -20
      expect(svg).to.match(/M\d+,-20/);
    });

    it('Should start parent wave paths from y=200', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 5, // Need parent waves
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Parent wave paths should start at y=200
      // x coordinate varies by tokenId, but y should be 200
      expect(svg).to.match(/M\d+,200/);
    });

    it('Should generate 12 wave paths', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 100, // 100+ refs = 12 wave paths
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      // Count path elements (excluding the frame path and grid paths)
      // The wave group should contain 12 wave paths
      const pathMatches = svg.match(/<path/g);
      expect(pathMatches).to.not.be.null;
      expect(pathMatches!.length).to.be.greaterThan(12); // At least 12 wave paths + frame + grids
    });

    it('Should generate 3 wave paths for low refCount (0-4)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 2, // 0-4 refs = 3 wave paths
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      const pathMatches = svg.match(/<path/g);
      expect(pathMatches).to.not.be.null;
      // 3 main waves + frame + grid paths
      expect(pathMatches!.length).to.be.greaterThan(3);
    });

    it('Should generate 7 wave paths for medium refCount (10-19)', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 15, // 10-19 refs = 7 wave paths
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      const pathMatches = svg.match(/<path/g);
      expect(pathMatches).to.not.be.null;
      // 7 main waves + frame + grid paths
      expect(pathMatches!.length).to.be.greaterThan(7);
    });

    it('Should generate both main and parent waves with different counts', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 50, // 50-99 refs = 10 main wave paths
        parentRefCount: 8, // 5-9 refs = 5 parent wave paths
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      const pathMatches = svg.match(/<path/g);
      expect(pathMatches).to.not.be.null;
      // 10 main waves + 5 parent waves + frame + grid paths
      expect(pathMatches!.length).to.be.greaterThan(15);
    });
  });

  describe('Edge Cases', () => {
    it('Should handle empty message string', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: '',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.be.a('string');
      expect(svg.length).to.be.greaterThan(0);
    });

    it('Should handle generation number 0', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 0,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('#000');
    });

    it('Should handle tree index number 999', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 50,
        treeIndex: 999,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('#999');
    });

    it('Should handle refCountValue 0', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 0,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.include('000');
    });

    it('Should handle same colorIndex and referenceColorIndex', async () => {
      const params = {
        tokenId: 1n,
        colorIndex: 5,
        referenceColorIndex: 5,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.be.a('string');
      // Should have the same color twice in gradient
      const colorCount = (svg.match(/B8B3FB/g) || []).length;
      expect(colorCount).to.be.greaterThanOrEqual(2);
    });

    it('Should handle very large tokenId', async () => {
      const params = {
        tokenId: 999999999999n,
        colorIndex: 0,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      };

      const svg = await fumi.tokenSVG(params);
      expect(svg).to.be.a('string');
      expect(svg.length).to.be.greaterThan(0);
    });
  });
});

/**
 * Issue #426 follow-up: the constants in Fumi.sol were pasted by hand and nothing
 * compared them with a source of truth (one sine entry was wrong since the first
 * commit), and nothing checked the output as XML or at its largest.
 */
describe('Fumi — source-of-truth and worst-case checks (Issue #426)', () => {
  let fumi: Fumi;
  let icons: NOROSIIcons;

  before(async () => {
    const dateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    await dateTime.waitForDeployment();
    icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    await icons.waitForDeployment();
    fumi = await (
      await ethers.getContractFactory('Fumi')
    ).deploy(await dateTime.getAddress(), await icons.getAddress());
    await fumi.waitForDeployment();
  });

  it('SIN_U24 holds round(sin(i × 0.1°) × 1e5) for all 901 entries', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'Fumi.sol'), 'utf8');
    const hex = /SIN_U24\s*=\s*hex"([0-9a-fA-F]+)"/.exec(source)?.[1];
    expect(hex, 'SIN_U24 literal').to.be.a('string');
    const bytes = Buffer.from(hex!, 'hex');
    expect(bytes.length).to.equal(901 * 3);

    const wrong: string[] = [];
    for (let i = 0; i <= 900; i++) {
      const v = bytes[i * 3] | (bytes[i * 3 + 1] << 8) | (bytes[i * 3 + 2] << 16);
      const expected = Math.round(Math.sin((i * Math.PI) / 1800) * 1e5);
      if (v !== expected) wrong.push(`[${i}] ${v} != ${expected}`);
    }
    expect(wrong).to.deep.equal([]);
  });

  it('draws the weather icon as a path from NOROSIIcons — no embedded font', async () => {
    for (let colorIndex = 0; colorIndex <= 13; colorIndex++) {
      const svg = await fumi.tokenSVG({
        tokenId: 1n,
        colorIndex,
        referenceColorIndex: 1,
        totalDistance: 100n,
        createdTimestamp: 1732980720n,
        message: 'Test',
        generation: 1,
        treeIndex: 0,
        refCountValue: 1,
        parentRefCount: 0,
        tree: 0,
      });
      const d = await icons.iconPath(colorIndex);
      expect(svg).to.include(
        `<path class="l i" transform="matrix(.02 0 0 -.02 152 38)" d="${d}"/>`,
      );
      expect(svg).to.not.include('@font-face');
      expect(svg).to.not.include('Norosi');
      expect(svg).to.not.include('base64');
      // No private-use glyph left behind.
      expect(/[-]/.test(svg)).to.equal(false);
      // colorIndex 13 (no weather recorded) has no outline: the icon is simply not there.
      // Nothing else about the image is special — there is no still-image variant.
      expect(svg).to.not.include('static');
      expect(d === '').to.equal(colorIndex === 13);
      assertWellFormedXml(svg);
    }
  });

  it('draws exactly the wave paths the app is held to (test/fixtures/wave-paths.json)', async () => {
    // The app redraws a token's smoke with the same arithmetic (packages/frontend/…/WaveSVG).
    // Its test reads the same file, so the two cannot drift apart unnoticed. On a deliberate
    // change of the wave algorithm, the assertion below prints the new paths.
    const { tokens } = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures/wave-paths.json'), 'utf8'),
    ) as {
      tokens: {
        tokenId: string;
        refCount: number;
        parentRefCount: number;
        main: string[];
        parent: string[];
      }[];
    };
    expect(tokens.length).to.be.greaterThan(0);
    for (const t of tokens) {
      const svg = await fumi.tokenSVG({
        tokenId: BigInt(t.tokenId),
        colorIndex: 2,
        referenceColorIndex: 3,
        totalDistance: 1000n,
        createdTimestamp: 1794356759n,
        message: '',
        generation: 1,
        treeIndex: 0,
        refCountValue: t.refCount,
        parentRefCount: t.parentRefCount,
        tree: 0,
      });
      const paths = (group: string) =>
        Array.from(
          new RegExp(`<g class="${group}">(.*?)</g>`, 's')
            .exec(svg)![1]
            .matchAll(/<path d="([^"]*)"/g),
          (m) => m[1],
        );
      expect(paths('wm'), `token ${t.tokenId}: own smoke`).to.deep.equal(t.main);
      expect(paths('wp'), `token ${t.tokenId}: inherited smoke`).to.deep.equal(t.parent);
    }
  });

  it('fits the 22,000-byte buffer and stays well-formed at the largest inputs', async function () {
    this.timeout(120_000);
    // The largest message that can be stored, once drawn: 54 code points as the NFT counts
    // them (a lead byte plus the bytes it announces), each a 4-byte unit whose last three
    // bytes are double quotes — 0xF0 and three 6-byte escapes, 19 bytes in every cell, each
    // cell its own <tspan>. Only the owner's mint() can store such bytes; 54 plain quotes,
    // the largest well-formed message, draw 702 bytes less.
    const message = Buffer.concat(
      Array.from({ length: 54 }, () => Buffer.from([0xf0, 0x22, 0x22, 0x22])),
    );
    // The wave paths differ in length from token to token by a few dozen bytes (400 random
    // tokenIds: 18,593–18,632 at colorIndex 0); the third id here is the longest of those.
    const tokenIds = [
      0n,
      351899220136904816n,
      300380294110162910187n,
      3n * 10n ** 20n + 90n * 10n ** 16n,
    ];
    let largest = 0;
    for (let colorIndex = 0; colorIndex <= 13; colorIndex++) {
      for (const tokenId of tokenIds) {
        const svg = await tokenSvgForRawMessage(fumi, {
          tokenId,
          colorIndex,
          referenceColorIndex: 13 - colorIndex,
          totalDistance: 20_015_000_000n,
          createdTimestamp: 4102444799n, // 2099-12-31 23:59
          message,
          generation: 999_999,
          treeIndex: 999,
          refCountValue: 999, // ≥100 → 12 main waves
          parentRefCount: 999, // ≥100 → 12 parent waves
          tree: 2n ** 128n - 1n,
        });
        const size = svg.length; // Latin-1: one character per byte
        largest = Math.max(largest, size);
        expect(size, `colorIndex ${colorIndex} tokenId ${tokenId}`).to.be.lessThan(22_000);
        expect(svg.match(/>\xf0&quot;&quot;&quot;<\/tspan>/g)).to.have.length(54);
        expect(svg.match(/<path d="M\d{3},-20/g)).to.have.length(12);
        expect(svg.match(/<path d="M\d{3},200/g)).to.have.length(12);
      }
      // Lone 0xF0 bytes are not UTF-8, so that image cannot be parsed as XML at all; the same
      // image with the largest well-formed message is.
      assertWellFormedXml(
        await fumi.tokenSVG({
          tokenId: tokenIds[2],
          colorIndex,
          referenceColorIndex: 13 - colorIndex,
          totalDistance: 20_015_000_000n,
          createdTimestamp: 4102444799n,
          message: '"'.repeat(54),
          generation: 999_999,
          treeIndex: 999,
          refCountValue: 999,
          parentRefCount: 999,
          tree: 2n ** 128n - 1n,
        }),
      );
    }
    // Measured: 19,219 bytes (colorIndex 12, the longest icon outline; a SEPT. date is one byte
    // longer, 19,220). Without the 5.5 KB embedded font the worst case sits 2.8 KB below the
    // buffer.
    expect(largest).to.be.greaterThan(19_100);
    expect(largest).to.be.lessThan(19_500);
  });
});
