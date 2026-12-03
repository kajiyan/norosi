/**
 * Issue #227 — unit tests for the mainnet deploy-balance decision used by both
 * `scripts/check-deploy-ready.ts` (preflight) and `scripts/deploy.ts` (last-line
 * guard). The function is pure, so this rides `pnpm contracts:test` with no
 * network or fixtures and gives the guard real CI coverage.
 */
import { expect } from 'chai';
import {
  classifyDeployBalance,
  DEPLOY_GAS_TOTAL,
  isKeylessRpcUrl,
  RECOMMENDED_MAINNET_BALANCE_WEI,
  requireMainnetRpcUrl,
} from '../scripts/deploy-gas';

const POL = 10n ** 18n;
const gwei = (n: number): bigint => BigInt(n) * 10n ** 9n;

describe('classifyDeployBalance (Issue #227 deploy-cost guard)', function () {
  const classifyMainnetBalance = (balance: bigint, fee: bigint | null) =>
    classifyDeployBalance(balance, fee, true);

  it('errors when balance is below the live projected cost', function () {
    const fee = gwei(1000); // projected ≈ 21 POL
    const v = classifyMainnetBalance(1n * POL, fee);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('below-projected');
    expect(v.projectedWei).to.equal(fee * DEPLOY_GAS_TOTAL);
  });

  it('warns thin-margin between the projection and 1.5× (above the 8 POL guideline)', function () {
    const fee = gwei(300); // projected ≈ 6.3 POL, 1.5× ≈ 9.5 POL
    const v = classifyMainnetBalance((85n * POL) / 10n, fee); // 8.5 POL
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.include('thin-margin');
    expect(v.reasons).to.not.include('below-guideline');
  });

  it('warns below-guideline when comfortably above the projection but under 8 POL', function () {
    const fee = gwei(75); // projected ≈ 1.6 POL, 1.5× ≈ 2.4 POL
    const v = classifyMainnetBalance(3n * POL, fee);
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.deep.equal(['below-guideline']);
  });

  it('is ok when ≥8 POL and comfortably above the projection', function () {
    const fee = gwei(25); // projected ≈ 0.5 POL
    const v = classifyMainnetBalance(8n * POL, fee);
    expect(v.level).to.equal('ok');
    expect(v.reasons).to.deep.equal([]);
  });

  it('errors when the fee is unavailable and balance is below 8 POL', function () {
    const v = classifyMainnetBalance(1n * POL, null);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('cannot-project');
    expect(v.projectedWei).to.equal(null);
  });

  it('warns (not errors) when the fee is unavailable but balance ≥ 8 POL', function () {
    const v = classifyMainnetBalance(8n * POL, null);
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.deep.equal(['cannot-project']);
  });

  it('treats a zero fee like an unavailable fee', function () {
    const v = classifyMainnetBalance(1n * POL, 0n);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('cannot-project');
  });

  describe('on a testnet', function () {
    const fee = gwei(30); // Amoy's usual fee → projected ≈ 0.57 POL

    it('errors below the projection, like mainnet (the old fixed 0.1 POL floor let this through)', function () {
      const v = classifyDeployBalance((2n * POL) / 10n, fee, false); // 0.2 POL
      expect(v.level).to.equal('error');
      expect(v.reasons).to.deep.equal(['below-projected']);
      expect(v.projectedWei).to.equal(fee * DEPLOY_GAS_TOTAL);
    });

    it('has no margin warning and no 8 POL guideline', function () {
      const v = classifyDeployBalance((7n * POL) / 10n, fee, false); // 0.7 POL: 1.2× the projection
      expect(v.level).to.equal('ok');
      expect(v.reasons).to.deep.equal([]);
      // The same balance and fee on mainnet draw both warnings.
      expect(classifyDeployBalance((7n * POL) / 10n, fee, true).reasons).to.deep.equal([
        'thin-margin',
        'below-guideline',
      ]);
    });

    it('errors when the fee is unavailable, whatever the balance (nothing was checked)', function () {
      for (const noFee of [null, 0n]) {
        for (const balance of [1n, 100n * POL]) {
          const v = classifyDeployBalance(balance, noFee, false);
          expect(v.level).to.equal('error');
          expect(v.reasons).to.deep.equal(['cannot-project', 'unverified']);
          expect(v.projectedWei).to.equal(null);
        }
      }
      // Mainnet has the 8 POL guideline to fall back on, so it is never "unverified".
      expect(classifyDeployBalance(1n, null, true).reasons).to.not.include('unverified');
      expect(classifyDeployBalance(100n * POL, null, true).reasons).to.not.include('unverified');
    });
  });

  it('pins the documented total and recommended floor', function () {
    expect(DEPLOY_GAS_TOTAL).to.equal(19_098_446n); // the Total row of DEPLOYMENT.md §1.1
    expect(RECOMMENDED_MAINNET_BALANCE_WEI).to.equal(8n * POL);
  });
});

describe('mainnet RPC rules (Issue #438)', function () {
  it('requires POLYGON_RPC_URL for the polygon network only', function () {
    for (const unset of [undefined, '', '   ']) {
      expect(() => requireMainnetRpcUrl('polygon', unset)).to.throw('POLYGON_RPC_URL must be set');
      expect(() => requireMainnetRpcUrl('amoy', unset)).to.not.throw();
      expect(() => requireMainnetRpcUrl('', unset)).to.not.throw(); // hardhat test / compile
    }
    expect(() => requireMainnetRpcUrl('polygon', 'https://polygon.example/v2/key')).to.not.throw();
    // .env.example copied without filling the key in
    expect(() =>
      requireMainnetRpcUrl('polygon', 'https://polygon-mainnet.g.alchemy.com/v2/YOUR-ALCHEMY-KEY'),
    ).to.throw('POLYGON_RPC_URL must be set');
  });

  const KEY = 'a1B2c3D4e5F6g7H8i9J0k1L2'; // shaped like a key; not a real one
  it('treats a URL without a key-like path or query as keyless', function () {
    for (const url of [
      'https://polygon-bor-rpc.publicnode.com',
      'https://polygon-bor-rpc.publicnode.com/', // trailing slash
      'https://polygon.drpc.org',
      'https://1rpc.io/matic', // public, with a path
      'https://rpc.ankr.com/polygon',
      'https://polygon.api.onfinality.io/public',
    ]) {
      expect(isKeylessRpcUrl(url), url).to.equal(true);
    }
  });

  it('treats a URL with a key in its path or query as keyed', function () {
    for (const url of [
      `https://polygon-mainnet.g.alchemy.com/v2/${KEY}`,
      `https://polygon-mainnet.infura.io/v3/${KEY}`,
      `https://polygon.gateway.tenderly.co/${KEY}`,
      `https://lb.drpc.org/ogrpc?network=polygon&dkey=${KEY}`,
      `https://rpc.ankr.com/polygon/${KEY}`,
      'https://user:secret@nd-123-456.p2pify.com', // credentials in the userinfo
    ]) {
      expect(isKeylessRpcUrl(url), url).to.equal(false);
    }
  });

  it('leaves an unset or unparsable URL to the provider', function () {
    expect(isKeylessRpcUrl('')).to.equal(false);
    expect(isKeylessRpcUrl('not a url')).to.equal(false);
  });
});
