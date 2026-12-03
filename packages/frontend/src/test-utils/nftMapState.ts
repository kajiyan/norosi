import nftMapReducer, { type NFTMapState } from '@/lib/slices/nftMapSlice';

/**
 * The nftMap slice's initial state with `overrides`, built from the reducer itself so a new
 * state field never has to be added to every test fixture.
 */
export const createNftMapState = (overrides: Partial<NFTMapState> = {}): NFTMapState => ({
  ...nftMapReducer(undefined, { type: '@@INIT' }),
  ...overrides,
});
