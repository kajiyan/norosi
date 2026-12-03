import { mintsOnChain } from '../signalId';

describe('mintsOnChain (NewMintModal submit branch, shared with the Bar center look)', () => {
  it.each([
    [false, undefined, false, false], // disconnected: always a signal
    [false, '42', true, false],
    [false, 'sig_1_ab', true, false],
    [true, undefined, false, true], // connected, nothing selected: NFT
    [true, '42', false, true], // out-of-range NFT parent: NFT mint
    [true, 'sig_1_ab', true, false], // in-range signal parent: chains a signal
    [true, 'sig_1_ab', false, true], // OUT-of-range signal parent: NFT mint
    [true, '42', true, true], // in-range NFT parent: on-chain relay
  ])('connected=%s parent=%s inRange=%s -> %s', (connected, parentId, inRange, expected) => {
    expect(mintsOnChain(connected, parentId, inRange)).toBe(expected);
  });
});
