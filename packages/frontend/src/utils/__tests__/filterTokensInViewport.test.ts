import { filterTokensInViewport } from '../mapDataTransform';
import type { ProcessedToken } from '@/types/mapTypes';

const at = (id: string, lng: number, lat = 35) =>
  ({ id, numericLatitude: lat, numericLongitude: lng }) as unknown as ProcessedToken;
const ids = (tokens: ProcessedToken[]) => tokens.map((t) => t.id);

describe('filterTokensInViewport', () => {
  it('keeps the tokens inside ordinary bounds', () => {
    const tokens = [at('in', 135), at('west', 125), at('east', 145), at('north', 135, 45)];
    expect(ids(filterTokensInViewport(tokens, [130, 30, 140, 40]))).toEqual(['in']);
  });

  // MapLibre unwraps bounds across the antimeridian; a token's longitude never leaves
  // [-180, 180], so the far side (-179° ≙ 181°) is inside west 170 / east 188 too.
  it.each([
    [
      [170, 30, 188, 40],
      ['near', 'far'],
    ],
    [
      [-190, 30, -170, 40],
      ['near', 'far'],
    ],
  ] as const)('spans the antimeridian: bounds %j', (bounds, expected) => {
    const tokens = [at('near', 175), at('far', -179), at('out', 160)];
    expect(ids(filterTokensInViewport(tokens, [...bounds]))).toEqual(expected);
  });
});
