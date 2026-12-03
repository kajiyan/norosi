/**
 * @fileoverview Unit tests for the WebGL smoke pipeline's pure helpers
 * (GL 実行系は jsdom では動かないため e2e パリティテストで検証する)
 */

import { gaussianWeights, parsePosterizeLevels, createSmokePipeline } from './smokePipeline';

describe('smokePipeline helpers', () => {
  describe('gaussianWeights', () => {
    it('normalizes to 1 over the full symmetric kernel', () => {
      const weights = gaussianWeights(3, 9);
      const total = weights.reduce((sum, w, i) => sum + (i === 0 ? w : 2 * w), 0);
      expect(total).toBeCloseTo(1, 6);
    });

    it('is monotonically decreasing from the center', () => {
      const weights = gaussianWeights(3, 9);
      for (let i = 1; i < weights.length; i++) {
        expect(weights[i]).toBeLessThan(weights[i - 1]);
      }
    });

    it('matches the gaussian ratio between taps', () => {
      const sigma = 2;
      const weights = gaussianWeights(sigma, 6);
      // w(i)/w(0) = exp(-i²/2σ²)
      expect(weights[2] / weights[0]).toBeCloseTo(Math.exp(-4 / (2 * sigma * sigma)), 6);
    });
  });

  describe('parsePosterizeLevels', () => {
    it("parses the default FILTER config ('0 0.5 1')", () => {
      expect(parsePosterizeLevels('0 0.5 1')).toEqual([0, 0.5, 1]);
    });

    it('tolerates extra whitespace', () => {
      expect(parsePosterizeLevels('  0   0.5\t1 ')).toEqual([0, 0.5, 1]);
    });

    it('falls back to the 3-level default on garbage input', () => {
      expect(parsePosterizeLevels('not numbers')).toEqual([0, 0.5, 1]);
    });

    it('supports other table sizes', () => {
      expect(parsePosterizeLevels('0 1')).toEqual([0, 1]);
    });
  });

  describe('createSmokePipeline filter-config validation', () => {
    const PARAMS = {
      gaussianBlur: 6,
      dilateRadius: 3,
      posterizeLevels: '0 0.5 1',
    };

    it('returns null for non-multiply blend modes WITHOUT consuming a GL context (CSS fallback path)', () => {
      const getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext');
      const result = createSmokePipeline(document.createElement('canvas'), {
        ...PARAMS,
        blendMode: 'screen',
      });
      expect(result).toBeNull();
      expect(getContextSpy).not.toHaveBeenCalled();
      getContextSpy.mockRestore();
    });

    it('proceeds to context creation for multiply', () => {
      const getContextSpy = jest
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(null); // jsdom には WebGL が無い → null フォールバック
      const result = createSmokePipeline(document.createElement('canvas'), {
        ...PARAMS,
        blendMode: 'multiply',
      });
      expect(getContextSpy).toHaveBeenCalledWith('webgl2', expect.any(Object));
      expect(result).toBeNull(); // context が無いので null（フォールバック）
      getContextSpy.mockRestore();
    });
  });
});
