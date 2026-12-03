/**
 * Issue #227 — unit tests for the mainnet deploy-balance decision used by both
 * `scripts/check-deploy-ready.ts` (preflight) and `scripts/deploy.ts` (last-line
 * guard). The function is pure, so this rides `pnpm contracts:test` with no
 * network or fixtures and gives the guard real CI coverage.
 */
import { expect } from 'chai';
import {
  classifyMainnetBalance,
  DEPLOY_GAS_TOTAL,
  RECOMMENDED_MAINNET_BALANCE_WEI,
} from '../scripts/deploy-gas';

const POL = 10n ** 18n;
const gwei = (n: number): bigint => BigInt(n) * 10n ** 9n;

describe('classifyMainnetBalance (Issue #227 deploy-cost guard)', function () {
  it('errors when balance is below the live projected cost', function () {
    const fee = gwei(1000); // projected ≈ 13.3 POL
    const v = classifyMainnetBalance(1n * POL, fee);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('below-projected');
    expect(v.projectedWei).to.equal(fee * DEPLOY_GAS_TOTAL);
  });

  it('warns thin-margin between the projection and 1.5× (above the 5 POL guideline)', function () {
    const fee = gwei(300); // projected ≈ 3.99 POL, 1.5× ≈ 5.99 POL
    const v = classifyMainnetBalance((55n * POL) / 10n, fee); // 5.5 POL
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.include('thin-margin');
    expect(v.reasons).to.not.include('below-guideline');
  });

  it('warns below-guideline when comfortably above the projection but under 5 POL', function () {
    const fee = gwei(100); // projected ≈ 1.33 POL, 1.5× ≈ 2.0 POL
    const v = classifyMainnetBalance(3n * POL, fee);
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.deep.equal(['below-guideline']);
  });

  it('is ok when ≥5 POL and comfortably above the projection', function () {
    const fee = gwei(25); // projected ≈ 0.33 POL
    const v = classifyMainnetBalance(5n * POL, fee);
    expect(v.level).to.equal('ok');
    expect(v.reasons).to.deep.equal([]);
  });

  it('errors when the fee is unavailable and balance is below 5 POL', function () {
    const v = classifyMainnetBalance(1n * POL, null);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('cannot-project');
    expect(v.projectedWei).to.equal(null);
  });

  it('warns (not errors) when the fee is unavailable but balance ≥ 5 POL', function () {
    const v = classifyMainnetBalance(5n * POL, null);
    expect(v.level).to.equal('warn');
    expect(v.reasons).to.deep.equal(['cannot-project']);
  });

  it('treats a zero fee like an unavailable fee', function () {
    const v = classifyMainnetBalance(1n * POL, 0n);
    expect(v.level).to.equal('error');
    expect(v.reasons).to.include('cannot-project');
  });

  it('pins the documented total and recommended floor', function () {
    expect(DEPLOY_GAS_TOTAL).to.equal(13_314_897n);
    expect(RECOMMENDED_MAINNET_BALANCE_WEI).to.equal(5n * POL);
  });
});
