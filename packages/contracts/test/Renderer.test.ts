import { expect } from 'chai';
import fs from 'fs';
import path from 'path';
import { ethers, network } from 'hardhat';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type { GeoRelationalNFT, GeoMetadata, Fumi, MockRenderer } from '../typechain-types';
import { getH3FromMillionths } from './helpers/h3Helper';
import { assertWellFormedXml, decodeTokenUri, messageCells, messageGrid } from './helpers/xml';

/**
 * Issue #426 — V2 renderer: GeoRelationalNFT hands raw token state (`tokenView`)
 * to a swappable IGeoMetadata, the owner can replace it until `lockRenderer()`,
 * and no well-formed (UTF-8) message can make the SVG ill-formed. Malformed UTF-8
 * is out of scope: only the owner's `mint()` or a signature over malformed bytes
 * could store it, and the signature server signs JS strings.
 */
describe('Renderer (swappable until locked) — Issue #426', function () {
  let owner: HardhatEthersSigner;
  let other: HardhatEthersSigner;
  let geoNFT: GeoRelationalNFT;
  let geoMetadata: GeoMetadata;
  let fumi: Fumi;
  let mock: MockRenderer;
  let geoMathAddress: string;

  const LAT = 35_678_900n;
  const LON = 139_766_100n;
  const ELEVATION = 40_0000n;

  async function mint(message: string, lat = LAT, lon = LON): Promise<bigint> {
    await (
      await geoNFT.mint(lat, lon, ELEVATION, 2, message, getH3FromMillionths(lat, lon))
    ).wait();
    return geoNFT.encodeTokenId(lat, lon);
  }

  /**
   * Real GeoMetadata contracts wired to the wrong thing. Their contractURI() is pure, so it
   * answers; only rendering a token reaches the broken dependency.
   */
  async function brokenRenderers(): Promise<string[]> {
    const GeoMetadataFactory = await ethers.getContractFactory('GeoMetadata');
    const FumiFactory = await ethers.getContractFactory('Fumi');
    const dateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    // (a) "Fumi" is some other contract.
    const notFumi = await GeoMetadataFactory.deploy(geoMathAddress);
    // (b) Fumi is real but its icons address is not an icons contract.
    const fumiWithBadIcons = await FumiFactory.deploy(await dateTime.getAddress(), geoMathAddress);
    const badIcons = await GeoMetadataFactory.deploy(await fumiWithBadIcons.getAddress());
    // (c) Fumi is real but its DateTime address is not the DateTime contract. (Fumi used to
    //     fall back to printing the raw timestamp, which let this through.)
    const fumiWithBadDateTime = await FumiFactory.deploy(geoMathAddress, await icons.getAddress());
    const badDateTime = await GeoMetadataFactory.deploy(await fumiWithBadDateTime.getAddress());
    return [
      await notFumi.getAddress(),
      await badIcons.getAddress(),
      await badDateTime.getAddress(),
    ];
  }

  beforeEach(async function () {
    [owner, other] = await ethers.getSigners();
    const dateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    const geoMath = await (await ethers.getContractFactory('GeoMath')).deploy();
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    fumi = await (
      await ethers.getContractFactory('Fumi')
    ).deploy(await dateTime.getAddress(), await icons.getAddress());
    geoMetadata = await (
      await ethers.getContractFactory('GeoMetadata')
    ).deploy(await fumi.getAddress());
    geoMathAddress = await geoMath.getAddress();
    geoNFT = await (
      await ethers.getContractFactory('GeoRelationalNFT')
    ).deploy(geoMathAddress, await geoMetadata.getAddress(), owner.address, owner.address, 250);
    await geoNFT.waitForDeployment();
    mock = await (await ethers.getContractFactory('MockRenderer')).deploy();
    await mock.waitForDeployment();
  });

  describe('construction', function () {
    it('exposes the renderer and starts unlocked', async function () {
      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());
      expect(await geoNFT.rendererLocked()).to.equal(false);
      expect(await geoMetadata.fumi()).to.equal(await fumi.getAddress());
    });

    it('emits RendererUpdated(0x0, renderer) and both refresh signals at genesis', async function () {
      const receipt = await geoNFT.deploymentTransaction()!.wait();
      const names = receipt!.logs.map((l) => geoNFT.interface.parseLog(l)!);
      const updated = names.find((e) => e.name === 'RendererUpdated')!;
      expect(updated.args.previousRenderer).to.equal(ethers.ZeroAddress);
      expect(updated.args.newRenderer).to.equal(await geoMetadata.getAddress());
      const batch = names.find((e) => e.name === 'BatchMetadataUpdate')!;
      expect(batch.args._fromTokenId).to.equal(0n);
      expect(batch.args._toTokenId).to.equal(ethers.MaxUint256);
      expect(names.some((e) => e.name === 'ContractURIUpdated')).to.equal(true);
    });

    it('rejects a renderer with no code (zero address or EOA)', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      for (const bad of [ethers.ZeroAddress, other.address]) {
        await expect(
          Factory.deploy(geoMathAddress, bad, owner.address, owner.address, 250),
        ).to.be.revertedWithCustomError(Factory, 'NotAContract');
      }
    });

    it('rejects a contract that is not a renderer (wrong address pasted)', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      // Fumi and GeoMath are real contracts but are not renderers. An existing
      // GeoRelationalNFT DOES answer contractURI(), but cannot render a token.
      for (const notRenderer of [
        await fumi.getAddress(),
        geoMathAddress,
        await geoNFT.getAddress(),
      ]) {
        await expect(
          Factory.deploy(geoMathAddress, notRenderer, owner.address, owner.address, 250),
        ).to.be.revertedWithCustomError(Factory, 'InvalidRenderer');
      }
    });

    it('rejects a renderer whose own wiring is broken (the dry run draws an image)', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      for (const candidate of await brokenRenderers()) {
        await expect(
          Factory.deploy(geoMathAddress, candidate, owner.address, owner.address, 250),
        ).to.be.revertedWithCustomError(Factory, 'InvalidRenderer');
      }
    });

    it('rejects a distance contract that is not one (it is immutable, and every relay calls it)', async function () {
      const Factory = await ethers.getContractFactory('GeoRelationalNFT');
      const renderer = await geoMetadata.getAddress();
      const deployWith = (geoMath: string) =>
        Factory.deploy(geoMath, renderer, owner.address, owner.address, 250);

      await expect(deployWith(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        Factory,
        'InvalidAddress',
      );
      await expect(deployWith(other.address)).to.be.revertedWithCustomError(
        Factory,
        'NotAContract',
      );
      // Another contract of the same deployment, pasted into the wrong slot.
      for (const wrong of [await fumi.getAddress(), renderer]) {
        await expect(deployWith(wrong)).to.be.revertedWithCustomError(Factory, 'InvalidGeoMath');
      }
      // A contract that does answer, judged by its answer: one degree across the antimeridian
      // is 111,195 m. The V1 distance contract said 39,963,880 m (it went the long way round).
      const fixed = async (metres: bigint) =>
        (await (await ethers.getContractFactory('FixedDistance')).deploy(metres)).getAddress();
      for (const wrong of [39_963_880n, 0n, 111_189n, 111_201n]) {
        await expect(deployWith(await fixed(wrong))).to.be.revertedWithCustomError(
          Factory,
          'InvalidGeoMath',
        );
      }
      for (const right of [111_190n, 111_195n, 111_200n]) {
        await (await deployWith(await fixed(right))).waitForDeployment();
      }
    });

    it('GeoMetadata rejects a zero Fumi address', async function () {
      const Factory = await ethers.getContractFactory('GeoMetadata');
      await expect(Factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        Factory,
        'ZeroAddressNotAllowed',
      );
    });
  });

  describe('tokenView', function () {
    it('returns the raw, un-escaped token state', async function () {
      const message = '<b>"raw" & \'kept\'</b>';
      const tokenId = await mint(message);
      const decoded = await geoNFT.decodeTokenId(tokenId);
      const v = await geoNFT.tokenView(tokenId);

      expect(v.nft).to.equal(await geoNFT.getAddress());
      expect(v.tokenId).to.equal(tokenId);
      expect(v.latitude).to.equal(LAT);
      expect(v.longitude).to.equal(LON);
      expect(v.elevation).to.equal(ELEVATION);
      expect(v.colorIndex).to.equal(2n);
      expect(v.tree).to.equal(decoded.tree);
      expect(v.generation).to.equal(0n);
      expect(v.treeIndex).to.equal(await geoNFT.tokenTreeIndex(tokenId));
      expect(v.createdTimestamp).to.equal(
        await geoNFT.createdTimestampOf(await geoNFT.getAddress(), tokenId),
      );
      expect(v.message).to.equal(message);
      expect(v.refCount).to.equal(0n);
      expect(v.uniqueRefCount).to.equal(0n);
      expect(v.totalDistance).to.equal(0n);
      expect(v.referenceColorIndex).to.equal(2n); // root: own colour
      expect(v.parentRefCount).to.equal(0n);
    });

    it('carries the parent colour / refCount and the child distance for a relay', async function () {
      const parentId = await mint('parent');
      const childLat = LAT + 10_000n;
      await (
        await geoNFT.mintWithChain(
          [await geoNFT.getAddress()],
          [parentId],
          childLat,
          LON,
          ELEVATION,
          5,
          'child',
          getH3FromMillionths(childLat, LON),
        )
      ).wait();
      const childId = await geoNFT.encodeTokenId(childLat, LON);

      const child = await geoNFT.tokenView(childId);
      expect(child.generation).to.equal(1n);
      expect(child.colorIndex).to.equal(5n);
      expect(child.referenceColorIndex).to.equal(2n); // parent's colour
      expect(child.parentRefCount).to.equal(1n);
      expect(child.tree).to.equal((await geoNFT.tokenView(parentId)).tree);

      const parent = await geoNFT.tokenView(parentId);
      expect(parent.refCount).to.equal(1n);
      expect(parent.uniqueRefCount).to.equal(1n);
      expect(parent.totalDistance).to.equal(await geoNFT.totalDistanceOf(parentId));
      expect(parent.totalDistance).to.be.greaterThan(0n);
    });

    it('tokenView / tokenURI revert ERC721NonexistentToken for an unminted id', async function () {
      await expect(geoNFT.tokenView(123n)).to.be.revertedWithCustomError(
        geoNFT,
        'ERC721NonexistentToken',
      );
      await expect(geoNFT.tokenURI(123n)).to.be.revertedWithCustomError(
        geoNFT,
        'ERC721NonexistentToken',
      );
    });
  });

  describe('tokenURI through the default renderer', function () {
    it('keeps the V1 JSON keys and external_url format', async function () {
      const tokenId = await mint('hello');
      const { json, svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));

      expect(Object.keys(json)).to.deep.equal([
        'name',
        'description',
        'external_url',
        'background_color',
        'image',
        'attributes',
      ]);
      expect(json.name).to.equal(`NOROSI #${tokenId}`);
      expect(json.background_color).to.equal('FFFFFF');
      // hardhat chain id (31337) → "amoy" slug, lowercase contract address, decimal token id.
      expect(json.external_url).to.equal(
        `https://norosi.xyz/item/amoy/${(await geoNFT.getAddress()).toLowerCase()}/${tokenId}`,
      );
      expect(json.attributes.map((a: any) => a.trait_type)).to.deep.equal([
        'Lat',
        'Lon',
        'Elev(m)',
        'Gen',
        'Dist(km)',
        'Refs',
        'Unique Refs',
        'Parent Refs',
        'Hemisphere',
        'Terrain',
        'Climate',
        'Waves',
        'Weather',
      ]);
      expect(messageCells(svg)).to.equal('hello');
      assertWellFormedXml(svg);
    });

    it('the XML checker really rejects what browsers reject (negative control)', function () {
      expect(() => assertWellFormedXml('<svg>a\u0000b</svg>')).to.throw();
      expect(() => assertWellFormedXml('<svg>a\u001bb</svg>')).to.throw();
      expect(() => assertWellFormedXml('<svg>a\uffffb</svg>')).to.throw();
      expect(() => assertWellFormedXml('<svg>a<b</svg>')).to.throw();
      expect(() => assertWellFormedXml('<svg>a\nb\tc 🌅</svg>')).to.not.throw();
    });

    const adversarial: Array<[string, string]> = [
      ['XML specials', '<>&"\''],
      ['markup injection', '</tspan><script>x</script><tspan>'],
      ['backslashes and JSON-ish text', 'a\\b\\"c\\n","x":"y'],
      ['newline / tab / CR', 'a\nb\tc\rd'],
      ['C0 control characters', 'a\u0000b\u0001c\u0008d\u000be\u000cf\u001bg\u001fh'],
      ['DEL (legal in XML)', 'a\u007fb'],
      ['U+FFFE and U+FFFF', 'a\ufffeb\uffffc'],
      ['U+FFFF as the last character', 'abc\uffff'],
      ['U+FFFE as the first character', '\ufffeabc'],
      ['U+FFFF as the only character', '\uffff'],
      ['a control character as the only character', '\u0000'],
      ['emoji (4-byte UTF-8)', 'こんにちは🌅🔥'],
      ['54 double quotes (largest escaped form)', '"'.repeat(54)],
      ['54 four-byte code points', '🌅'.repeat(54)],
      ['empty', ''],
    ];

    adversarial.forEach(([label, message], i) => {
      it(`produces valid JSON and well-formed SVG for: ${label}`, async function () {
        const tokenId = await mint(message, LAT + BigInt(i + 1) * 1000n, LON);
        const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId)); // throws on bad JSON / UTF-8
        assertWellFormedXml(svg);
        // The stored message itself is never altered — only its rendering is sanitised.
        expect(await geoNFT.textOf(tokenId)).to.equal(message);
      });
    });

    it('replaces XML-illegal characters instead of emitting them', async function () {
      const tokenId = await mint('a\u0000b\u001bc\ufffed\uffffe');
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      // C0 controls become an empty cell, U+FFFE / U+FFFF become U+FFFD.
      expect(messageCells(svg)).to.equal('a·b·c\ufffdd\ufffde');
    });

    it('replaces U+FFFE / U+FFFF at the very start and end of the message', async function () {
      const tokenId = await mint('\ufffex\uffff');
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      expect(messageCells(svg)).to.equal('\ufffdx\ufffd');
    });

    it('leaves neighbouring legal characters alone (U+FFFD, U+FFFC, U+FEFF, DEL, astral)', async function () {
      const message = '\ufffd\ufffc\ufeff\u007f\u{1ffff}';
      const tokenId = await mint(message);
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      expect(messageCells(svg)).to.equal(message);
    });
  });

  describe('attributes say what is recorded and drawn', function () {
    /** A real token's state; each test overrides fields and asks the renderer to draw it. */
    let base: Record<string, unknown>;

    beforeEach(async function () {
      base = (await geoNFT.tokenView(await mint('x'))).toObject();
    });

    async function render(overrides: Record<string, unknown>) {
      const { json, svg } = decodeTokenUri(await geoMetadata.tokenURI({ ...base, ...overrides }));
      const attr = (name: string) => json.attributes.find((a: any) => a.trait_type === name);
      return { json, svg, attr };
    }

    it('has no rarity tier', async function () {
      const { attr } = await render({});
      expect(attr('Rarity')).to.equal(undefined);
    });

    /** Waves drawn in the main group (the token's own smoke). */
    const visibleMainWaves = (svg: string) =>
      /<g class="wm">(.*?)<\/g>/s.exec(svg)![1].match(/<path /g)!.length;

    // Every threshold of Fumi's wave table, from both sides.
    for (const [refCount, waves] of [
      [0, 3],
      [4, 3],
      [5, 5],
      [9, 5],
      [10, 7],
      [19, 7],
      [20, 9],
      [49, 9],
      [50, 10],
      [99, 10],
      [100, 12],
      [999, 12],
    ]) {
      it(`Waves is ${waves} for ${refCount} relays — what the image shows, as Fumi reports it`, async function () {
        const { svg, attr } = await render({ refCount });
        expect(visibleMainWaves(svg)).to.equal(waves);
        expect(await fumi.ownWaveCount(refCount)).to.equal(BigInt(waves));
        expect(attr('Waves')).to.deep.equal({
          display_type: 'number',
          trait_type: 'Waves',
          value: waves,
        });
      });
    }

    it('a token without weather (colour 13) has its smoke too: only the icon and the Weather attribute are missing', async function () {
      // V1 drew colour 13 as a still image (`class="static"`): no smoke, no relay count, no
      // distance — a token minted while the weather service was down could never show its
      // relays. Now it is drawn like any other, in its own grey.
      for (const [refCount, waves] of [
        [0, 3],
        [7, 5],
        [250, 12],
      ]) {
        const withWeather = await render({ colorIndex: 2, refCount });
        const { svg, attr } = await render({ colorIndex: 13, refCount });
        expect(svg).to.not.include('static');
        expect(visibleMainWaves(svg)).to.equal(waves);
        expect(attr('Waves').value).to.equal(waves);
        expect(attr('Weather')).to.equal(undefined);
        // The same picture as a token with weather, apart from the colour and the icon.
        const neutral = (x: string) =>
          x.replace(/#[0-9A-F]{6}/g, '#······').replace(/(<path class="l i"[^>]* d=")[^"]*/, '$1');
        expect(neutral(svg)).to.equal(neutral(withWeather.svg));
        expect(svg).to.include('#B2B2B2'); // its own grey
        expect(svg).to.match(/<path class="l i"[^>]* d=""\/>/); // no icon outline
      }
    });

    it('Weather names the weather behind each colour; 13 (none recorded) has no Weather', async function () {
      const names = [
        'Clear Sky',
        'Mainly Clear',
        'Partly Cloudy',
        'Overcast',
        'Drizzle',
        'Slight Rain',
        'Moderate Rain',
        'Freezing Rain',
        'Heavy Rain',
        'Thunderstorm',
        'Heavy Thunderstorm',
        'Snow',
        'Fog',
      ];
      for (let colorIndex = 0; colorIndex < names.length; colorIndex++) {
        const { attr } = await render({ colorIndex });
        expect(attr('Weather'), `colorIndex ${colorIndex}`).to.deep.equal({
          trait_type: 'Weather',
          value: names[colorIndex],
        });
      }
      const none = await render({ colorIndex: 13 });
      expect(none.attr('Weather')).to.equal(undefined);
      expect(none.attr('Waves')).to.exist; // the JSON stays valid without the last attribute
    });

    it('land below sea level is not called ocean', async function () {
      // elevation is in ten-thousandths of a metre
      expect((await render({ elevation: -4_300_000n })).attr('Terrain').value).to.equal(
        'Below Sea Level',
      );
      expect((await render({ elevation: -10_000n })).attr('Terrain').value).to.equal(
        'Below Sea Level',
      );
      expect((await render({ elevation: 0n })).attr('Terrain').value).to.equal('Lowland');
      expect((await render({ elevation: 5_000n })).attr('Terrain').value).to.equal('Lowland');
    });

    it('elevation is whole metres rounded down, so the number and the terrain label agree', async function () {
      // -0.4 m is a real token (a zero-metre district). Cut toward zero it showed
      // "Elev(m): 0" next to "Below Sea Level"; rounded down it is -1 everywhere.
      for (const [elevation, metres, terrain] of [
        [-4_000n, -1, 'Below Sea Level'],
        [-1n, -1, 'Below Sea Level'],
        [-10_000n, -1, 'Below Sea Level'],
        [-10_001n, -2, 'Below Sea Level'],
        [-4_305_000n, -431, 'Below Sea Level'],
        [0n, 0, 'Lowland'],
        [9_999n, 0, 'Lowland'],
        [37_769_999n, 3776, 'Mountain'],
      ] as [bigint, number, string][]) {
        const { attr, json } = await render({ elevation });
        expect(attr('Elev(m)').value, `${elevation}`).to.equal(metres);
        expect(attr('Terrain').value, `${elevation}`).to.equal(terrain);
        expect(json.description, `${elevation}`).to.include(` ${metres}m`);
      }
    });
  });

  describe('contractURI', function () {
    it('describes the work, as valid JSON with the same keys as before', async function () {
      const uri = await geoNFT.contractURI();
      const json = JSON.parse(
        Buffer.from(uri.replace('data:application/json;base64,', ''), 'base64').toString('utf8'),
      );
      expect(Object.keys(json)).to.deep.equal([
        'name',
        'description',
        'image',
        'banner_image',
        'featured_image',
        'external_link',
      ]);
      expect(json.description).to.match(
        /^NOROSI \(\u72fc\u7159\) is a smoke signal for the present day\. /,
      );
      expect(json.description).to.include("that day's weather");
      expect(json.description).to.match(/drawn by the contract itself\.$/);
    });
  });

  describe('message layout on the 9×6 grid', function () {
    /**
     * What ends up in which cell — the shared table in test/fixtures/grid-layout-vectors.json.
     * The app's manuscript paper is held to the SAME file
     * (packages/frontend/src/lib/__tests__/genkouyoushiOnchainParity.test.ts).
     */
    const VECTORS: { label: string; message: string; cells: string }[] = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'grid-layout-vectors.json'), 'utf8'),
    ).vectors;

    /** The cells of the message grid, as the image draws them. */
    async function cellsOf(message: string): Promise<string> {
      const tokenId = await mint(message);
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      return messageCells(svg);
    }

    for (const { label, message, cells } of VECTORS) {
      it(label, async function () {
        expect(await cellsOf(message)).to.equal(cells);
      });
    }

    it('every character has its own coordinates (no shared coordinate list, no white space)', async function () {
      const tokenId = await mint('a b\n😀c');
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      const text = /<text text-anchor="middle">(.*?)<\/text>/s.exec(svg)![1];
      expect(text).to.equal(
        '<tspan x="72" y="74">a</tspan><tspan x="136" y="74">b</tspan>' +
          '<tspan x="72" y="122">😀</tspan><tspan x="104" y="122">c</tspan>',
      );
    });

    it('a modifier is written into the cell before it — the character it follows, or an empty cell', async function () {
      const tokenId = await mint('👍🏽 🏽x');
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      const text = /<text text-anchor="middle">(.*?)<\/text>/s.exec(svg)![1];
      expect(text).to.equal(
        '<tspan x="72" y="74">👍🏽</tspan><tspan x="104" y="74">🏽</tspan>' +
          '<tspan x="136" y="74">x</tspan>',
      );
    });

    describe('a message that asks for more rows than the grid has', function () {
      // Not something the app produces (it clamps its input), but the contract stores any
      // 54 code points. The image then drops the breaks instead of hiding characters.
      for (const [label, message, expected] of [
        ['a seventh line', 'a\nb\nc\nd\ne\nf\ng', 'a·b·c·d·e·f·g'],
        ['only breaks before the text', '\n\n\n\n\n\nx', '······x'],
        ['a break on the last row', 'x'.repeat(46) + '\ny', 'x'.repeat(46) + '·y'],
        [
          'six short lines and a long one',
          'a\nb\nc\nd\ne\n123456789\nxyz',
          'a·b·c·d·e·123456789·xyz',
        ],
      ]) {
        it(`${label}: every character is still drawn`, async function () {
          const cells = await cellsOf(message);
          expect(cells).to.equal(expected);
          expect(cells.replace(/·/g, '')).to.equal(message.replace(/\n/g, ''));
        });
      }

      it('a message that fits keeps its breaks, even when they run past the grid', async function () {
        // Trailing breaks ask for rows nobody writes into: nothing is lost, so nothing changes.
        expect(await cellsOf('a\nb\n\n\n\n\n\n\n')).to.equal('a········b');
      });
    });

    it('fills all 54 cells and no more', async function () {
      const tokenId = await mint('あ'.repeat(54));
      const { svg } = decodeTokenUri(await geoNFT.tokenURI(tokenId));
      expect(messageGrid(svg)).to.deep.equal(Array(54).fill('あ'));
    });

    it('the stored message is untouched — only the image is laid out', async function () {
      const tokenId = await mint('あ い\nう');
      expect(await geoNFT.textOf(tokenId)).to.equal('あ い\nう');
    });
  });

  describe('setRenderer', function () {
    it('is owner-only', async function () {
      await expect(
        geoNFT.connect(other).setRenderer(await mock.getAddress()),
      ).to.be.revertedWithCustomError(geoNFT, 'OwnableUnauthorizedAccount');
    });

    it('rejects an address with no code', async function () {
      await expect(geoNFT.setRenderer(other.address)).to.be.revertedWithCustomError(
        geoNFT,
        'NotAContract',
      );
      await expect(geoNFT.setRenderer(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        geoNFT,
        'NotAContract',
      );
    });

    it('rejects a contract that is not a renderer, and keeps the current one', async function () {
      // The realistic mistake: pasting another address from the deployment manifest.
      for (const notRenderer of [
        await fumi.getAddress(),
        geoMathAddress,
        await geoNFT.getAddress(),
      ]) {
        await expect(geoNFT.setRenderer(notRenderer)).to.be.revertedWithCustomError(
          geoNFT,
          'InvalidRenderer',
        );
      }
      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());
    });

    it('rejects a contract that answers contractURI() but cannot render a token', async function () {
      // The costly mistake: followed by lockRenderer(), every tokenURI would revert forever.
      // (1) another NOROSI NFT contract — e.g. the V1 address, which is all over the docs.
      const otherNft = await (
        await ethers.getContractFactory('GeoRelationalNFT')
      ).deploy(geoMathAddress, await geoMetadata.getAddress(), owner.address, owner.address, 250);
      expect(await otherNft.contractURI()).to.not.equal('');
      // (2) a real GeoMetadata wired to the wrong Fumi / a Fumi wired to the wrong icons.
      const candidates = [await otherNft.getAddress(), ...(await brokenRenderers())];
      for (const candidate of candidates) {
        await expect(geoNFT.setRenderer(candidate)).to.be.revertedWithCustomError(
          geoNFT,
          'InvalidRenderer',
        );
      }
      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());
    });

    it('names the error for a target that succeeds but returns nothing', async function () {
      // A lone STOP opcode: every call succeeds with empty return data, like a contract with
      // an empty fallback. A typed try/catch would surface this as a revert with no reason.
      const silent = ethers.Wallet.createRandom().address;
      await network.provider.send('hardhat_setCode', [silent, '0x00']);
      await expect(geoNFT.setRenderer(silent)).to.be.revertedWithCustomError(
        geoNFT,
        'InvalidRenderer',
      );
    });

    it('rejects a target whose answer is not a non-empty string', async function () {
      const word = (n: number): string => ethers.zeroPadValue(ethers.toBeHex(n), 32).slice(2);
      /** A contract that answers every call with `payload` (CODECOPY the payload, RETURN it). */
      const answering = async (payload: string): Promise<string> => {
        const data = payload.replace(/^0x/, '');
        const len = (data.length / 2).toString(16).padStart(4, '0');
        const target = ethers.Wallet.createRandom().address;
        await network.provider.send('hardhat_setCode', [
          target,
          `0x61${len}600e60003961${len}6000f3${data}`,
        ]);
        return target;
      };
      // Each of these is 96 bytes or more, and each reads back as "" (or not at all) through
      // tokenURI() / contractURI(): accepted, it would blank every token — for good, if
      // lockRenderer() followed.
      for (const [what, payload] of [
        ['96 zero bytes', word(0) + word(0) + word(0)],
        ['an empty string padded to 96 bytes', word(0x20) + word(0) + word(0)],
        ['a length that runs past the data', word(0x20) + word(33) + word(0)],
        ['a string that starts somewhere else', word(0x40) + word(1) + word(0)],
      ]) {
        await expect(
          geoNFT.setRenderer(await answering(payload)),
          what,
        ).to.be.revertedWithCustomError(geoNFT, 'InvalidRenderer');
      }
      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());

      // The same kind of contract answering a real string is a renderer as far as the dry
      // run can tell.
      const answersX = await answering(ethers.AbiCoder.defaultAbiCoder().encode(['string'], ['x']));
      await expect(geoNFT.setRenderer(answersX)).to.emit(geoNFT, 'RendererUpdated');
      expect(await geoNFT.contractURI()).to.equal('x');
    });

    it('a candidate can be exercised against a live token BEFORE switching', async function () {
      const tokenId = await mint('preview');
      // ethers returns a frozen Result; toObject() makes it passable as a struct argument.
      const view = (await geoNFT.tokenView(tokenId)).toObject();
      expect(await mock.tokenURI(view)).to.equal(`mock:${tokenId}:preview`);
      // …and the NFT still uses the current renderer.
      expect(await geoNFT.tokenURI(tokenId)).to.match(/^data:application\/json;base64,/);
    });

    it('switches tokenURI / contractURI and emits the refresh signals', async function () {
      const tokenId = await mint('<raw>');
      const before = await geoNFT.tokenURI(tokenId);

      await expect(geoNFT.setRenderer(await mock.getAddress()))
        .to.emit(geoNFT, 'RendererUpdated')
        .withArgs(await geoMetadata.getAddress(), await mock.getAddress())
        .and.to.emit(geoNFT, 'BatchMetadataUpdate')
        .withArgs(0n, ethers.MaxUint256)
        .and.to.emit(geoNFT, 'ContractURIUpdated');

      expect(await geoNFT.renderer()).to.equal(await mock.getAddress());
      expect(await geoNFT.tokenURI(tokenId)).to.equal(`mock:${tokenId}:<raw>`);
      expect(await geoNFT.contractURI()).to.equal('mock:contract');

      // Token state is untouched by a renderer swap.
      expect(await geoNFT.ownerOf(tokenId)).to.equal(owner.address);
      expect(await geoNFT.textOf(tokenId)).to.equal('<raw>');
      expect(await geoNFT.totalSupply()).to.equal(1n);

      // Switching back restores byte-identical output.
      await geoNFT.setRenderer(await geoMetadata.getAddress());
      expect(await geoNFT.tokenURI(tokenId)).to.equal(before);
    });

    it('the dry run renders a live token when there is one', async function () {
      const blankOnly = await (await ethers.getContractFactory('BlankOnlyRenderer')).deploy();
      const candidate = await blankOnly.getAddress();
      // Nothing minted: the blank view is all there is to try, and this renderer draws it.
      await geoNFT.setRenderer(candidate);
      await geoNFT.setRenderer(await geoMetadata.getAddress());
      // With a token minted, the same candidate is caught before it replaces the renderer.
      const tokenId = await mint('live');
      await expect(geoNFT.setRenderer(candidate)).to.be.revertedWithCustomError(
        geoNFT,
        'InvalidRenderer',
      );
      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());
      expect(await geoNFT.tokenURI(tokenId)).to.match(/^data:application\/json;base64,/);
    });

    it('naming the current renderer again only re-emits the refresh signals', async function () {
      await mint('live');
      const current = await geoMetadata.getAddress();
      const tx = await geoNFT.setRenderer(current);
      await expect(tx)
        .to.emit(geoNFT, 'BatchMetadataUpdate')
        .withArgs(0n, ethers.MaxUint256)
        .and.to.emit(geoNFT, 'ContractURIUpdated');
      // Nothing was updated, so it does not say so …
      await expect(tx).to.not.emit(geoNFT, 'RendererUpdated');
      expect(await geoNFT.renderer()).to.equal(current);
      // … and no image is drawn: that costs millions of gas, two events do not.
      expect((await tx.wait())!.gasUsed).to.be.lessThan(60_000n);

      // A different renderer — even an identical copy — does get the dry run.
      const copy = await (
        await ethers.getContractFactory('GeoMetadata')
      ).deploy(await fumi.getAddress());
      const swap = await geoNFT.setRenderer(await copy.getAddress());
      await expect(swap)
        .to.emit(geoNFT, 'RendererUpdated')
        .withArgs(current, await copy.getAddress());
      expect((await swap.wait())!.gasUsed).to.be.greaterThan(1_000_000n);
    });

    it('works while paused (a rendering fix must not depend on minting being open)', async function () {
      await geoNFT.pause();
      await geoNFT.setRenderer(await mock.getAddress());
      expect(await geoNFT.contractURI()).to.equal('mock:contract');
    });
  });

  describe('lockRenderer', function () {
    it('is owner-only', async function () {
      await expect(geoNFT.connect(other).lockRenderer()).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
    });

    it('is one-way: after it, the renderer can never change', async function () {
      const tokenId = await mint('locked');
      const before = await geoNFT.tokenURI(tokenId);

      await expect(geoNFT.lockRenderer()).to.emit(geoNFT, 'RendererLocked');
      expect(await geoNFT.rendererLocked()).to.equal(true);

      await expect(geoNFT.setRenderer(await mock.getAddress())).to.be.revertedWithCustomError(
        geoNFT,
        'RendererIsLocked',
      );
      await expect(geoNFT.lockRenderer()).to.be.revertedWithCustomError(geoNFT, 'RendererIsLocked');

      expect(await geoNFT.renderer()).to.equal(await geoMetadata.getAddress());
      expect(await geoNFT.tokenURI(tokenId)).to.equal(before);
      // Minting is unaffected by the lock.
      await mint('after lock', LAT + 5_000n, LON);
    });

    it('marketplaces can still be told to refresh after the lock (the collection images are off-chain)', async function () {
      const tokenId = await mint('locked');
      const before = await geoNFT.tokenURI(tokenId);
      const current = await geoMetadata.getAddress();
      await geoNFT.lockRenderer();

      const tx = await geoNFT.setRenderer(current);
      await expect(tx)
        .to.emit(geoNFT, 'BatchMetadataUpdate')
        .withArgs(0n, ethers.MaxUint256)
        .and.to.emit(geoNFT, 'ContractURIUpdated');
      await expect(tx).to.not.emit(geoNFT, 'RendererUpdated');

      // Nothing the lock protects has moved, and nobody else can do it.
      expect(await geoNFT.renderer()).to.equal(current);
      expect(await geoNFT.rendererLocked()).to.equal(true);
      expect(await geoNFT.tokenURI(tokenId)).to.equal(before);
      await expect(geoNFT.connect(other).setRenderer(current)).to.be.revertedWithCustomError(
        geoNFT,
        'OwnableUnauthorizedAccount',
      );
      // An identical copy is still a different renderer.
      const copy = await (
        await ethers.getContractFactory('GeoMetadata')
      ).deploy(await fumi.getAddress());
      await expect(geoNFT.setRenderer(await copy.getAddress())).to.be.revertedWithCustomError(
        geoNFT,
        'RendererIsLocked',
      );
    });
  });

  it('still advertises ERC-4906 / ERC-5521 / ERC-2981 / ERC-721', async function () {
    for (const id of ['0x49064906', '0x74342b55', '0x2a55205a', '0x80ac58cd']) {
      expect(await geoNFT.supportsInterface(id), id).to.equal(true);
    }
  });
});
