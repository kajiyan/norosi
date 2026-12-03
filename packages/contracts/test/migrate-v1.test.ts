import { expect } from 'chai';
import { ethers } from 'hardhat';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type { GeoRelationalNFT, MockRenderer } from '../typechain-types';
import { getH3FromMillionths } from './helpers/h3Helper';
import { assertSelfContainedSvg, decodeForgivingBase64, decodeTokenUri } from './helpers/xml';
import {
  compareStates,
  findUnreceivableHolders,
  gasPayerFromKey,
  migrate,
  sendFailureReason,
  nftAt,
  readH3FromLogs,
  readTokens,
} from '../scripts/migrate-v1';
import { classifyRpcError, isRetryableRpcError, withRetry } from '../scripts/cutover-shared';
import { checkTokenUris, validateContractUri, validateTokenUri } from '../scripts/check-token-uris';

/**
 * Issue #426 — the V1 → V2 cutover tooling. The "source" here is the same
 * contract code as the target; the scripts only use the read surface that V1
 * and V2 share (totalSupply / tokenByIndex / decodeTokenId / textOf / ownerOf /
 * referringOf / FumiMinted).
 */
describe('migrate-v1 / check-token-uris (Issue #426 cutover tooling)', function () {
  this.timeout(120_000);

  let owner: HardhatEthersSigner;
  let seedSigner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let gasPayer: HardhatEthersSigner;
  let source: GeoRelationalNFT;
  let target: GeoRelationalNFT;

  async function deployStack(authorizedSigner: string): Promise<GeoRelationalNFT> {
    const dateTime = await (await ethers.getContractFactory('DateTime')).deploy();
    const geoMath = await (await ethers.getContractFactory('GeoMath')).deploy();
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    const fumi = await (
      await ethers.getContractFactory('Fumi')
    ).deploy(await dateTime.getAddress(), await icons.getAddress());
    const meta = await (
      await ethers.getContractFactory('GeoMetadata')
    ).deploy(await fumi.getAddress());
    const nft = await (
      await ethers.getContractFactory('GeoRelationalNFT')
    ).deploy(
      await geoMath.getAddress(),
      await meta.getAddress(),
      authorizedSigner,
      owner.address,
      250,
    );
    await nft.waitForDeployment();
    return nft;
  }

  const LON = 139_700_000n;
  const lat = (n: number) => 35_600_000n + BigInt(n) * 1_000n;

  /**
   * Source history: three trees, relays (incl. a grandchild), awkward messages,
   * a token that changed hands after its mint, and a long (SSTORE2) message.
   *   tree 0: A(owner) ── B(alice, later transferred to bob) ── D(alice)
   *   tree 1: C(owner, pointer-mode text)
   *   tree 2: E(alice, message with XML specials + newline)
   *           └─ F(owner)
   */
  async function seedSource() {
    const self = await source.getAddress();
    const mintRoot = (n: number, to: HardhatEthersSigner, color: number, message: string) =>
      source
        .connect(owner)
        .mint(lat(n), LON, BigInt(n) * 10_000n, color, message, getH3FromMillionths(lat(n), LON))
        .then((tx) => tx.wait())
        .then(async () => {
          const id = await source.encodeTokenId(lat(n), LON);
          if (to.address !== owner.address) {
            await (await source.connect(owner).transferFrom(owner.address, to.address, id)).wait();
          }
          return id;
        });
    const mintChild = async (n: number, parent: bigint, color: number, message: string) => {
      await (
        await source
          .connect(owner)
          .mintWithChain(
            [self],
            [parent],
            lat(n),
            LON,
            BigInt(n) * 10_000n,
            color,
            message,
            getH3FromMillionths(lat(n), LON),
          )
      ).wait();
      return source.encodeTokenId(lat(n), LON);
    };

    const a = await mintRoot(0, owner, 0, 'A 名古屋城');
    const b = await mintChild(1, a, 1, 'B');
    const c = await mintRoot(2, owner, 13, 'ポインタ保存になる長いことば'.repeat(3).slice(0, 54));
    const d = await mintChild(3, b, 5, 'D');
    const e = await mintRoot(4, alice, 12, '<E> & "quotes"\nline2');
    const f = await mintChild(5, e, 3, 'F');
    // B changes hands after its mint.
    await (await source.connect(owner).transferFrom(owner.address, bob.address, b)).wait();
    return { a, b, c, d, e, f };
  }

  beforeEach(async function () {
    [owner, seedSigner, alice, bob, gasPayer] = await ethers.getSigners();
    source = await deployStack(owner.address);
    target = await deployStack(seedSigner.address);
  });

  async function run(opts: { limit?: number; execute?: boolean } = {}) {
    const src = nftAt(await source.getAddress(), ethers.provider);
    const h3ByTokenId = await readH3FromLogs(src, 0, await ethers.provider.getBlockNumber(), 1000);
    return migrate({
      source: src,
      target: nftAt(await target.getAddress(), gasPayer),
      seedSigner,
      h3ByTokenId,
      execute: opts.execute ?? true,
      limit: opts.limit,
    });
  }

  it('re-mints every token in order so the target matches the source field by field', async function () {
    const ids = await seedSource();

    const dry = await run({ execute: false });
    expect(dry.minted).to.equal(0);
    expect(dry.remaining).to.equal(6);
    expect(await target.totalSupply()).to.equal(0n);

    const result = await run();
    expect(result.errors).to.deep.equal([]);
    expect(result.minted).to.equal(6);
    expect(result.remaining).to.equal(0);

    // Spot-check against the contracts directly (independent of readTokens/compareStates).
    expect(await target.totalSupply()).to.equal(6n);
    for (let i = 0; i < 6; i++) {
      expect(await target.tokenByIndex(i)).to.equal(await source.tokenByIndex(i));
    }
    expect(await target.ownerOf(ids.b)).to.equal(bob.address); // current holder, not the minter
    expect(await target.ownerOf(ids.e)).to.equal(alice.address);
    expect(await target.textOf(ids.e)).to.equal('<E> & "quotes"\nline2');
    expect(await target.textOf(ids.c)).to.equal(await source.textOf(ids.c));
    const d = await target.decodeTokenId(ids.d);
    expect(d.generation).to.equal(2n);
    expect(d.tree).to.equal(0n);
    expect((await target.decodeTokenId(ids.f)).tree).to.equal(2n);
    expect(await target.tokenTreeIndex(ids.d)).to.equal(await source.tokenTreeIndex(ids.d));
    expect(await target.refCountOf(ids.a)).to.equal(1n);
    const [, parents] = await target.referringOf(await target.getAddress(), ids.d);
    expect(parents[0][0]).to.equal(ids.b);

    // The H3 strings were copied verbatim from the source's logs.
    const tgtH3 = await readH3FromLogs(
      nftAt(await target.getAddress(), ethers.provider),
      0,
      await ethers.provider.getBlockNumber(),
      1000,
    );
    const srcH3 = await readH3FromLogs(
      nftAt(await source.getAddress(), ethers.provider),
      0,
      await ethers.provider.getBlockNumber(),
      1000,
    );
    expect(tgtH3.size).to.equal(6);
    for (const [tokenId, h3] of srcH3) expect(tgtH3.get(tokenId)).to.deep.equal(h3);

    // Re-running is a no-op.
    const again = await run();
    expect(again.minted).to.equal(0);
    expect(again.errors).to.deep.equal([]);
    expect(await target.totalSupply()).to.equal(6n);
  });

  it('resumes after an interrupted run and picks up tokens minted on the source later', async function () {
    await seedSource();
    const first = await run({ limit: 2 });
    expect(first.minted).to.equal(2);
    expect(first.remaining).to.equal(4);
    expect(first.errors).to.deep.equal([]);

    // A late mint on the source (before it is paused).
    await (
      await source.connect(owner).mint(lat(9), LON, 0, 2, 'late', getH3FromMillionths(lat(9), LON))
    ).wait();

    const second = await run();
    expect(second.minted).to.equal(5);
    expect(second.remaining).to.equal(0);
    expect(second.errors).to.deep.equal([]);
    expect(await target.totalSupply()).to.equal(7n);
  });

  it('refuses to continue when the target is not a prefix of the source', async function () {
    await seedSource();
    // Someone minted something else on the target first.
    await (
      await target
        .connect(owner)
        .mint(lat(50), LON, 0, 0, 'foreign', getH3FromMillionths(lat(50), LON))
    ).wait();
    await expect(run()).to.be.rejectedWith(/not an exact prefix/);
    expect(await target.totalSupply()).to.equal(1n);
  });

  it("refuses a seeding key that is not the target's authorizedSigner", async function () {
    await seedSource();
    const src = nftAt(await source.getAddress(), ethers.provider);
    await expect(
      migrate({
        source: src,
        target: nftAt(await target.getAddress(), gasPayer),
        seedSigner: alice,
        h3ByTokenId: new Map(),
        execute: true,
      }),
    ).to.be.rejectedWith(/not the target's authorizedSigner/);
  });

  it('compareStates reports a real difference and the documented uniqueRefCount warning', async function () {
    await seedSource();
    await run();
    const src = await readTokens(nftAt(await source.getAddress(), ethers.provider));
    const tgt = await readTokens(nftAt(await target.getAddress(), ethers.provider));
    expect(compareStates(src, tgt).errors).to.deep.equal([]);

    const tampered = tgt.map((t, i) => (i === 3 ? { ...t, message: 'changed' } : t));
    expect(compareStates(src, tampered).errors).to.have.length(1);
    expect(compareStates(src, tampered).errors[0]).to.match(/message differs/);

    const fewerUnique = tgt.map((t, i) => (i === 0 ? { ...t, uniqueRefCount: 0n } : t));
    const r = compareStates(src, fewerUnique);
    expect(r.errors).to.deep.equal([]);
    expect(r.warnings.some((w) => /uniqueRefCount/.test(w))).to.equal(true);

    // A wrong refCount is an error; a different holder is reported separately.
    const wrongRefs = tgt.map((t, i) => (i === 0 ? { ...t, refCount: 5n } : t));
    expect(compareStates(src, wrongRefs).errors[0]).to.match(/refCount is 5, expected 1/);
    const otherOwner = tgt.map((t, i) => (i === 2 ? { ...t, owner: alice.address } : t));
    const o = compareStates(src, otherOwner);
    expect(o.errors).to.deep.equal([]);
    expect(o.ownerDiffs).to.have.length(1);
    // Two snapshots cannot tell on WHICH contract the token moved, so the line names both
    // holders and both cases — it must not tell a holder who received the copy on the
    // target to "give it back".
    expect(o.ownerDiffs[0]).to.include(src[2].owner).and.to.include(alice.address);
    expect(o.ownerDiffs[0]).to.match(/moved on the SOURCE.*moved on the TARGET/s);
    expect(o.ownerDiffs[0]).to.not.match(/changed hands on the source after/);

    // References to other contracts are not migrated: said for the token until its copy on
    // the target has such references again (the holder re-added them), then no more.
    const aboutExternal = (target: typeof tgt, source = src) =>
      compareStates(source, target).warnings.filter((w) => /references to other contracts/.test(w));
    const withRefs = src.map((t, i) => (i === 1 ? { ...t, hasExternalRefs: true } : t));
    expect(aboutExternal(tgt, withRefs)).to.have.length(1);
    expect(aboutExternal(tgt.slice(0, 1), withRefs)).to.have.length(1); // copy not minted yet
    const readded = tgt.map((t, i) => (i === 1 ? { ...t, hasExternalRefs: true } : t));
    expect(aboutExternal(readded, withRefs)).to.deep.equal([]);
  });

  it('a token that changed hands on the source after being re-minted fails the match but not the rest', async function () {
    const ids = await seedSource();
    await run({ limit: 3 });
    // Token A moves on the source after its copy already exists on the target.
    await (await source.connect(owner).transferFrom(owner.address, alice.address, ids.a)).wait();

    const result = await run();
    expect(result.minted).to.equal(3); // the remainder is still minted
    expect(result.remaining).to.equal(0);
    expect(result.errors).to.have.length(1);
    expect(result.errors[0]).to.match(/owner differs/);
  });

  it('the final match is against the source as it is AFTER minting, not as it was before', async function () {
    const ids = await seedSource();
    const src = nftAt(await source.getAddress(), ethers.provider);
    const h3 = await readH3FromLogs(src, 0, await ethers.provider.getBlockNumber(), 1000);
    const result = await migrate({
      source: src,
      target: nftAt(await target.getAddress(), gasPayer),
      seedSigner,
      // Called after the source has been read and before the mints start: the moment a live
      // (not yet paused) source keeps changing while the script works.
      h3ByTokenId: async () => {
        await (
          await source
            .connect(owner)
            .mint(lat(9), LON, 0, 2, 'late', getH3FromMillionths(lat(9), LON))
        ).wait();
        await (
          await source.connect(owner).transferFrom(owner.address, alice.address, ids.a)
        ).wait();
        return h3;
      },
      execute: true,
    });
    // It used to compare with the list read before minting and report a clean match.
    expect(result.minted).to.equal(6);
    expect(result.sourceCount).to.equal(7);
    expect(result.remaining).to.equal(1); // the late token: run again
    expect(result.errors).to.have.length(1);
    // The message names who has to transfer what — the script cannot do it.
    expect(result.errors[0]).to.match(/owner differs/);
    expect(result.errors[0]).to.include(
      `on the target, ${owner.address} has to transfer token ${ids.a} to ${alice.address}`,
    );
  });

  it('a dry run lists references to other contracts before anything is minted', async function () {
    const ids = await seedSource();
    const other = await (await ethers.getContractFactory('MinimalExternal721Mock')).deploy();
    await (await source.connect(owner).setNode(ids.d, [await other.getAddress()], [[1]])).wait();

    const dry = await run({ execute: false });
    expect(dry.minted).to.equal(0);
    const external = dry.warnings.filter((w) => /references to other contracts/.test(w));
    expect(external).to.have.length(1);
    expect(external[0]).to.include(String(ids.d));
  });

  it('a holder that cannot receive ERC-721 stops the run before anything is sent', async function () {
    const ids = await seedSource();
    // A contract with no onERC721Received, reached by a plain transferFrom.
    const blackHole = await (await ethers.getContractFactory('MinimalExternal721Mock')).deploy();
    const blackHoleAddress = await blackHole.getAddress();
    await (await source.connect(owner).transferFrom(owner.address, blackHoleAddress, ids.c)).wait();

    const dry = await run({ execute: false });
    expect(dry.errors).to.have.length(1);
    expect(dry.errors[0]).to.match(/does not accept ERC-721/);
    expect(dry.errors[0]).to.include(blackHoleAddress);

    // Even a run limited to the tokens before it refuses: it could never finish.
    await expect(run({ limit: 1 })).to.be.rejectedWith(/cannot receive their token/);
    expect(await target.totalSupply()).to.equal(0n);

    // …and it refuses BEFORE the log scan (thousands of requests on a real network), not after.
    let scanned = false;
    await expect(
      migrate({
        source: nftAt(await source.getAddress(), ethers.provider),
        target: nftAt(await target.getAddress(), gasPayer),
        seedSigner,
        h3ByTokenId: async () => {
          scanned = true;
          return new Map();
        },
        execute: true,
      }),
    ).to.be.rejectedWith(/cannot receive their token/);
    expect(scanned).to.equal(false);
  });

  it('a mint that cannot be sent says which token, why, and that running again is safe', async function () {
    const ids = await seedSource();
    await run({ limit: 2 });
    await (await target.connect(owner).pause()).wait();

    const failure = await run().then(
      () => null,
      (e: Error) => e.message,
    );
    expect(failure).to.be.a('string');
    expect(failure).to.include(`token ${ids.c}`); // the third token in mint order
    expect(failure).to.match(/EnforcedPause/); // the contract's own reason, by name
    expect(failure).to.match(/2 of 6 .* on the target/);
    expect(failure).to.match(/[Rr]un again/);
    expect(await target.totalSupply()).to.equal(2n);

    // Unpaused, the next run simply continues.
    await (await target.connect(owner).unpause()).wait();
    const result = await run();
    expect(result.minted).to.equal(4);
    expect(result.errors).to.deep.equal([]);
  });

  it('names the contract’s reason for a refused mint from the raw revert data', async function () {
    const nft = nftAt(await target.getAddress(), gasPayer);
    // What a real node hands back for a refused estimateGas: no name, only the selector.
    const refused = (data: string) =>
      Object.assign(new Error('execution reverted (unknown custom error)'), {
        code: 'CALL_EXCEPTION',
        data,
      });
    const selector = (signature: string) => ethers.id(signature).slice(0, 10);
    expect(sendFailureReason(nft, refused(selector('EnforcedPause()')))).to.equal(
      'the contract refused it with EnforcedPause()',
    );
    const expired =
      selector('ExpiredSignature(uint256)') + (1700000000).toString(16).padStart(64, '0');
    expect(sendFailureReason(nft, refused(expired))).to.equal(
      'the contract refused it with ExpiredSignature(1700000000)',
    );
    // ethers nests the node's error; and anything without revert data is passed on as it is.
    expect(sendFailureReason(nft, { error: { data: selector('InvalidSignature()') } })).to.match(
      /InvalidSignature\(\)/,
    );
    expect(
      sendFailureReason(nft, new Error('insufficient funds for gas * price + value')),
    ).to.match(/insufficient funds/);
  });

  it('mints through the signer the script builds on a real network (Wallet + NonceManager)', async function () {
    await seedSource();
    // main() pays gas with `NonceManager(Wallet(key, provider))`: signed here, sent raw —
    // a different path from the hardhat signers the other tests use.
    const wallet = ethers.Wallet.createRandom();
    await (
      await owner.sendTransaction({ to: wallet.address, value: ethers.parseEther('5') })
    ).wait();
    const sender = gasPayerFromKey(wallet.privateKey);
    expect(await sender.getAddress()).to.equal(wallet.address);

    const src = nftAt(await source.getAddress(), ethers.provider);
    const result = await migrate({
      source: src,
      target: nftAt(await target.getAddress(), sender),
      seedSigner,
      h3ByTokenId: await readH3FromLogs(src, 0, await ethers.provider.getBlockNumber(), 1000),
      execute: true,
    });
    expect(result.minted).to.equal(6);
    expect(result.remaining).to.equal(0);
    expect(result.errors).to.deep.equal([]);
    expect(await ethers.provider.getTransactionCount(wallet.address)).to.equal(6);
  });

  it('a contract holder that accepts ERC-721 is minted to like anyone else', async function () {
    const ids = await seedSource();
    const wallet = await (await ethers.getContractFactory('MaliciousReceiver')).deploy(); // Passthrough mode
    const walletAddress = await wallet.getAddress();
    await (await source.connect(owner).transferFrom(owner.address, walletAddress, ids.f)).wait();

    const result = await run();
    expect(result.errors).to.deep.equal([]);
    expect(await target.ownerOf(ids.f)).to.equal(walletAddress);
  });

  it('rejects a limit that is not a positive integer', async function () {
    await seedSource();
    for (const limit of [Number('10枚'), -1, 0, 1.5]) {
      await expect(run({ limit })).to.be.rejectedWith(/limit must be a positive integer/);
    }
    expect(await target.totalSupply()).to.equal(0n);
  });

  it('when nothing is left to mint, reads each contract once and loads no H3 logs', async function () {
    await seedSource();
    await run();
    let loaded = false;
    // readTokens asks for totalSupply twice per read (before and after).
    const supplyCalls = { source: 0, target: 0 };
    const counted = <T extends object>(nft: T, key: keyof typeof supplyCalls): T =>
      new Proxy(nft, {
        get(inner, prop) {
          if (prop === 'totalSupply') supplyCalls[key]++;
          return Reflect.get(inner, prop, inner);
        },
      });
    const result = await migrate({
      source: counted(nftAt(await source.getAddress(), ethers.provider), 'source'),
      target: counted(nftAt(await target.getAddress(), gasPayer), 'target'),
      seedSigner,
      h3ByTokenId: async () => {
        loaded = true;
        return new Map();
      },
      execute: true,
    });
    expect(result.minted).to.equal(0);
    expect(result.remaining).to.equal(0);
    expect(result.errors).to.deep.equal([]);
    expect(loaded).to.equal(false);
    expect(supplyCalls).to.deep.equal({ source: 2, target: 2 });
  });

  it('an RPC that refuses the question is not read as "this holder cannot receive"', async function () {
    const ids = await seedSource();
    const wallet = await (await ethers.getContractFactory('MaliciousReceiver')).deploy();
    await (
      await source.connect(owner).transferFrom(owner.address, await wallet.getAddress(), ids.f)
    ).wait();
    const tokens = await readTokens(nftAt(await source.getAddress(), ethers.provider));

    const real = nftAt(await target.getAddress(), gasPayer);
    const provider = real.runner!.provider!;
    const answering = (call: () => Promise<string>) =>
      ({
        getAddress: () => real.getAddress(),
        runner: {
          getAddress: () => gasPayer.getAddress(),
          provider: { getCode: (a: string) => provider.getCode(a), call },
        },
      }) as unknown as Parameters<typeof findUnreceivableHolders>[0];
    const failing = (message: string, code: unknown) =>
      answering(async () => {
        throw Object.assign(new Error(message), { code });
      });

    // The node does not take the request at all: nothing is known about the holder.
    await expect(
      findUnreceivableHolders(failing('method not found', -32601), tokens),
    ).to.be.rejectedWith(/method not found/);
    // The holder's own code fails: that is "cannot receive".
    const reverted = await findUnreceivableHolders(
      failing('execution reverted', 'CALL_EXCEPTION'),
      tokens,
    );
    expect(reverted).to.have.length(1);
    expect(reverted[0]).to.include(await wallet.getAddress());
  });

  describe('reading a contract that is still minting', function () {
    /** A stand-in whose supply changes between calls, as a live contract's would. */
    function liveContract(supplies: bigint[]) {
      let call = 0;
      return {
        getAddress: async () => '0x0000000000000000000000000000000000000001',
        totalSupply: async () => supplies[Math.min(call++, supplies.length - 1)],
        tokenByIndex: async (i: number) => BigInt(i + 10),
        ownerOf: async () => alice.address,
        decodeTokenId: async () => ({
          latitude: 0n,
          longitude: 0n,
          elevation: 0n,
          colorIndex: 0n,
          tree: 0n,
          generation: 0n,
        }),
        tokenTreeIndex: async () => 0n,
        textOf: async () => '',
        referringOf: async () => [[], []],
        refCountOf: async () => 0n,
        uniqueRefCountOf: async () => 0n,
      } as unknown as Parameters<typeof readTokens>[0];
    }

    it('reads again when a token was minted during the read', async function () {
      const lines: string[] = [];
      // before 1 → after 2 (moved) → before 2 → after 2 (stable)
      const tokens = await readTokens(liveContract([1n, 2n, 2n, 2n]), (l) => lines.push(l));
      expect(tokens.map((t) => t.tokenId)).to.deep.equal([10n, 11n]);
      expect(lines.some((l) => /supply changed during the read \(1 → 2\)/.test(l))).to.equal(true);
    });

    it('gives up with a clear message when the supply never settles', async function () {
      await expect(readTokens(liveContract([1n, 2n, 3n, 4n, 5n, 6n, 7n]))).to.be.rejectedWith(
        /kept minting while it was being read/,
      );
    });
  });

  describe('withRetry', function () {
    const rpcError = (message: string, code: unknown, extra: object = {}) =>
      Object.assign(new Error(message), { code, ...extra });

    it('repeats a transient failure, and says so each time', async function () {
      const lines: string[] = [];
      let calls = 0;
      const out = await withRetry(
        async () => {
          if (++calls < 3) throw rpcError('429 Too Many Requests', 'SERVER_ERROR');
          return 'ok';
        },
        { baseDelayMs: 1, log: (l) => lines.push(l) },
      );
      expect(out).to.equal('ok');
      expect(calls).to.equal(3);
      expect(lines).to.have.length(2);
      expect(lines[0]).to.match(/retry 1\/7 .*429 Too Many Requests/);
    });

    it('does not repeat what cannot change: a revert, a bad ABI, a refused request', async function () {
      for (const e of [
        rpcError('execution reverted', 'CALL_EXCEPTION'),
        rpcError('could not decode result data', 'BAD_DATA'),
        rpcError('block range is too wide', -32602),
        rpcError('VM Exception while processing transaction: reverted', -32603),
        rpcError('missing revert data', 'UNKNOWN_ERROR', { data: '0x08c379a0' }),
        // what the in-process hardhat network throws for a revert with no reason
        rpcError('Transaction reverted without a reason string', undefined, { data: '0x' }),
        rpcError('wrapped', 'UNKNOWN_ERROR', {
          error: { code: -32602, message: 'invalid params' },
        }),
      ]) {
        expect(isRetryableRpcError(e), e.message).to.equal(false);
        let calls = 0;
        await expect(
          withRetry(
            async () => {
              calls++;
              throw e;
            },
            { baseDelayMs: 1, log: () => {} },
          ),
        ).to.be.rejectedWith(e.message);
        expect(calls, e.message).to.equal(1);
      }
      expect(isRetryableRpcError(rpcError('timeout', 'TIMEOUT'))).to.equal(true);
      expect(isRetryableRpcError(new Error('socket hang up'))).to.equal(true);
    });

    it('tells the contract’s own failure from a request that is wrong', function () {
      // A revert, or return data that does not decode: the CONTRACT's answer. The tokenURI
      // check reports only these as "this token does not render".
      expect(classifyRpcError(rpcError('execution reverted', 'CALL_EXCEPTION'))).to.equal(
        'contract',
      );
      expect(classifyRpcError(rpcError('could not decode result data', 'BAD_DATA'))).to.equal(
        'contract',
      );
      // Arguments that do not fit the ABI, a method the node does not have: the REQUEST is
      // wrong. Not retried, and not blamed on the renderer either.
      expect(classifyRpcError(rpcError('invalid tuple', 'INVALID_ARGUMENT'))).to.equal('rejected');
      expect(classifyRpcError(rpcError('method not found', -32601))).to.equal('rejected');
      // A provider's own code for "block range too wide" cannot be told from its rate limit.
      expect(classifyRpcError(rpcError('query returned more than 10000 results', -32005))).to.equal(
        'transient',
      );
    });

    it('a call that runs out of gas or of the node’s execution time is the contract’s failure', function () {
      // No revert data and a generic code: only the wording tells them from a network error.
      // Repeated as "transient", each would cost minutes per token before being reported.
      for (const message of [
        'out of gas',
        'gas required exceeds allowance (50000000)',
        'execution aborted (timeout = 5s)',
        'Transaction ran out of gas',
        'exceeds block gas limit',
      ]) {
        expect(classifyRpcError(rpcError(message, -32000)), message).to.equal('contract');
      }
      // The network's own timeout is still worth another try.
      expect(classifyRpcError(rpcError('timeout', 'TIMEOUT'))).to.equal('transient');
      expect(classifyRpcError(rpcError('request timed out', -32000))).to.equal('transient');
    });
  });

  describe('what the tokenURI check accepts', function () {
    const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

    it('decodes base64 the way a browser does', function () {
      expect(decodeForgivingBase64('QQ==', 'x').toString()).to.equal('A');
      expect(decodeForgivingBase64('QQ', 'x').toString()).to.equal('A'); // padding is optional
      expect(decodeForgivingBase64('QUJD\nREVG', 'x').toString()).to.equal('ABCDEF');
      // Issue #426: a length of 4n+1 cannot be decoded by any browser. Node's Buffer accepts it.
      expect(() => decodeForgivingBase64('QUJDR', 'x')).to.throw(/4n\+1/);
      expect(() => decodeForgivingBase64('QU!D', 'x')).to.throw(/outside the alphabet/);
    });

    it('rejects metadata that is not valid UTF-8, like the image', function () {
      const image = `data:image/svg+xml;base64,${Buffer.from(svg('')).toString('base64')}`;
      const uriOf = (name: Buffer) =>
        'data:application/json;base64,' +
        Buffer.concat([
          Buffer.from('{"name":"'),
          name,
          Buffer.from(`","image":"${image}"}`),
        ]).toString('base64');
      expect(decodeTokenUri(uriOf(Buffer.from('のろし'))).json.name).to.equal('のろし');
      // 0xFF never appears in UTF-8. Decoded leniently it becomes U+FFFD and the JSON parses.
      expect(() => decodeTokenUri(uriOf(Buffer.from([0xff])))).to.throw(
        /tokenURI JSON is not valid UTF-8/,
      );
    });

    it('rejects a contractURI that is not valid UTF-8 either', function () {
      const uriOf = (name: Buffer) =>
        'data:application/json;base64,' +
        Buffer.concat([Buffer.from('{"name":"'), name, Buffer.from('"}')]).toString('base64');
      expect(() => validateContractUri(uriOf(Buffer.from('狼煙')))).to.not.throw();
      expect(() => validateContractUri(uriOf(Buffer.from([0xe7, 0x8b])))).to.throw(
        /contractURI JSON is not valid UTF-8/,
      );
    });

    it('reads a data URL to its end, as a browser does', function () {
      const font = (url: string) => svg(`<style>@font-face{font-family:"N";src:${url}}</style>`);
      // Line-wrapped base64: a browser drops the white space and decodes the whole of it.
      expect(() =>
        assertSelfContainedSvg(font('url("data:font/woff2;base64,AAAA BBBB")')),
      ).to.not.throw();
      expect(() =>
        assertSelfContainedSvg(font('url("data:font/woff2;base64,AAAA BBBBB")')),
      ).to.throw(/4n\+1/);
      // No media type is still a data URL.
      expect(() => assertSelfContainedSvg(svg('<image href="data:;base64,QUJDR"/>'))).to.throw(
        /4n\+1/,
      );
      // Not base64: nothing to decode, and nothing outside the document.
      expect(() =>
        assertSelfContainedSvg(svg('<image href="data:image/svg+xml,%3Csvg%3E%3C/svg%3E"/>')),
      ).to.not.throw();
      // White space in an unquoted url() is not a URL at all in CSS: the resource is not loaded.
      expect(() => assertSelfContainedSvg(font('url(data:font/woff2;base64,AAAA BBBB)'))).to.throw(
        /white space/,
      );
    });

    it('rejects an embedded data URL a browser cannot load (the V1 font failure)', function () {
      const font = (b64: string) =>
        svg(`<style>@font-face{font-family:"N";src:url(data:font/woff2;base64,${b64})}</style>`);
      expect(() => assertSelfContainedSvg(font('d09GMgABAAAA'))).to.not.throw();
      expect(() => assertSelfContainedSvg(font('d09GMgABAAAAA'))).to.throw(
        /embedded data URL #1.*4n\+1/,
      );
      expect(() => assertSelfContainedSvg(svg('<image href="data:image/png;base64,"/>'))).to.throw(
        /is empty/,
      );
    });

    it('rejects anything that points outside the SVG, and accepts internal references', function () {
      expect(() =>
        assertSelfContainedSvg(
          svg('<defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/>'),
        ),
      ).to.not.throw();
      for (const outside of [
        '<image href="https://example.com/a.png"/>',
        '<image xlink:href="ipfs://Qm/a.png"/>',
        '<style>@font-face{src:url("https://example.com/f.woff2")}</style>',
        '<style>@import "https://example.com/a.css";</style>',
        '<style>@import"a.css";</style>',
        '<style>@font-face{src:url( "https://example.com/f.woff2" )}</style>',
      ]) {
        expect(() => assertSelfContainedSvg(svg(outside)), outside).to.throw(/outside itself/);
      }
    });

    it('does not read references out of the text a user wrote', function () {
      // A renderer that writes the message as running text. Searched as a raw string, a
      // message of six letters — url(a) — made every such check fail, for anyone to trigger.
      for (const message of [
        'url(a)',
        'href="https://example.com"',
        '@import "x.css"',
        'data:image/png;base64,A',
      ]) {
        const escaped = message.replace(/"/g, '&quot;');
        expect(
          () => assertSelfContainedSvg(svg(`<text>${escaped}</text>`)),
          message,
        ).to.not.throw();
      }
      // …while the same words where a browser does look are still refused.
      expect(() => assertSelfContainedSvg(svg('<rect fill="url(a)"/>'))).to.throw(/outside itself/);
      expect(() => assertSelfContainedSvg(svg('<rect style="fill:url(a.svg#g)"/>'))).to.throw(
        /outside itself/,
      );
    });
  });

  it('check-token-uris reports a reverting candidate at once, as the renderer’s failure', async function () {
    await seedSource();
    await run();
    const nft = target as unknown as Parameters<typeof checkTokenUris>[0];
    // A real GeoMetadata wired to something that is not Fumi: contractURI answers, tokenURI reverts.
    const notFumi = await (await ethers.getContractFactory('MinimalExternal721Mock')).deploy();
    const broken = await (
      await ethers.getContractFactory('GeoMetadata')
    ).deploy(await notFumi.getAddress());

    const result = await checkTokenUris(nft, {
      candidate: broken as unknown as Parameters<typeof checkTokenUris>[0],
    });
    // One failure per token and none for the contractURI. A revert is not retried — if it
    // were, this test would wait minutes per token.
    expect(result.failures.map((f) => f.subject)).to.have.length(6);
    expect(result.failures.every((f) => /^token /.test(f.subject))).to.equal(true);
  });

  it('check-token-uris blames a missing tokenView on the target only when the contract said so', async function () {
    await seedSource();
    await run();
    const active = await ethers.getContractAt('GeoMetadata', await target.renderer());
    const candidate = active as unknown as Parameters<typeof checkTokenUris>[0];
    const withTokenView = (failure: Error) =>
      new Proxy(target, {
        get: (inner, prop) =>
          prop === 'tokenView'
            ? async () => {
                throw failure;
              }
            : Reflect.get(inner, prop, inner),
      }) as unknown as Parameters<typeof checkTokenUris>[0];

    // V1 has no tokenView: the call reverts. That is the one case the "V2 only" wording fits.
    await expect(
      checkTokenUris(
        withTokenView(Object.assign(new Error('execution reverted'), { code: 'CALL_EXCEPTION' })),
        { candidate },
      ),
    ).to.be.rejectedWith(/can only be checked against a V2 contract/);
    // A node that refuses the request says nothing about the contract: the error comes through as it is.
    const refused = checkTokenUris(
      withTokenView(Object.assign(new Error('method not found'), { code: -32601 })),
      { candidate },
    );
    await expect(refused).to.be.rejectedWith(/method not found/);
    await expect(refused).to.not.be.rejectedWith(/V2 contract/);
  });

  it('check-token-uris passes the real renderer and catches a broken candidate', async function () {
    await seedSource();
    await run();
    const nft = target as unknown as Parameters<typeof checkTokenUris>[0];

    const ok = await checkTokenUris(nft);
    expect(ok.checked).to.equal(6);
    expect(ok.failures).to.deep.equal([]);

    // The active renderer, addressed as a candidate, passes too…
    const active = await ethers.getContractAt('GeoMetadata', await target.renderer());
    const viaCandidate = await checkTokenUris(nft, {
      candidate: active as unknown as Parameters<typeof checkTokenUris>[0],
    });
    expect(viaCandidate.failures).to.deep.equal([]);

    // …called as the NFT contract will call it: a renderer that answers only the NFT passes.
    const onlyNft = await (
      await ethers.getContractFactory('OnlyNftRenderer')
    ).deploy(await target.getAddress(), await active.getAddress());
    const asNft = await checkTokenUris(nft, {
      candidate: onlyNft as unknown as Parameters<typeof checkTokenUris>[0],
    });
    expect(asNft.failures).to.deep.equal([]);

    // …and a renderer that returns garbage fails for the contractURI and every token,
    // without having been switched to.
    const mock: MockRenderer = await (await ethers.getContractFactory('MockRenderer')).deploy();
    const bad = await checkTokenUris(nft, {
      candidate: mock as unknown as Parameters<typeof checkTokenUris>[0],
    });
    expect(bad.failures).to.have.length(7);
    expect(await target.renderer()).to.equal(await active.getAddress());

    // The chain slug is part of the check: a URI rendered here says "amoy", so it must not
    // pass as a Polygon one (the renderer's chainid-137 branch only runs on the real chain).
    const firstId: bigint = await target.tokenByIndex(0);
    const uri = await target.tokenURI(firstId);
    const address = await target.getAddress();
    expect(() => validateTokenUri(uri, address, firstId, 31337n)).to.not.throw();
    expect(() => validateTokenUri(uri, address, firstId, 137n)).to.throw(/external_url/);
  });
});
