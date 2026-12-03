import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateMainWavePaths, generateParentWavePaths } from '../waveGenerator';

/**
 * The app draws a token's smoke with the same integer arithmetic as the on-chain image
 * (Fumi.sol). "The same" includes how a negative number is divided: Solidity cuts toward
 * zero, `Math.floor` cuts downward. With `Math.floor` (in the sine interpolation and in the
 * 1:2:1 smoothing) every path differed from the contract's by one unit in the fifth decimal
 * — invisible, but not the same picture.
 *
 * The paths below are the contract's own: packages/contracts/test/Fumi.test.ts checks that
 * Fumi.tokenSVG produces exactly this file.
 */
const FIXTURE = join(__dirname, '../../../../../../contracts/test/fixtures/wave-paths.json');
const TOKENS: {
  tokenId: string;
  refCount: number;
  parentRefCount: number;
  main: string[];
  parent: string[];
}[] = JSON.parse(readFileSync(FIXTURE, 'utf8')).tokens;

describe('wave paths — the app draws what the on-chain image draws', () => {
  it.each(TOKENS)(
    'token $tokenId ($refCount relays, parent $parentRefCount): every path is identical',
    ({ tokenId, refCount, parentRefCount, main, parent }) => {
      expect(generateMainWavePaths(tokenId, refCount).map((p) => p.d)).toEqual(main);
      expect(generateParentWavePaths(tokenId, parentRefCount).map((p) => p.d)).toEqual(parent);
    },
  );
});
