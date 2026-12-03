import { marqueeRepeatCount } from '../marquee';

describe('marqueeRepeatCount', () => {
  it('covers viewport + one period even when every copy is 1px narrower than the period, and no more', () => {
    // Map (width up to 360, 24px text) and list bars (88px window, 12px text), with margin
    for (let viewport = 1; viewport <= 800; viewport += 7) {
      for (let period = 2; period <= 1400; period += 3) {
        const n = marqueeRepeatCount(viewport, period);
        expect(n * (period - 1)).toBeGreaterThanOrEqual(viewport + period);
        expect((n - 1) * (period - 1)).toBeLessThan(viewport + period);
      }
    }
  });

  it('needs two copies once one copy is wider than the viewport', () => {
    // A 54-character list message: 55 × 12px + 6px gap, in the 88px bar
    expect(marqueeRepeatCount(88, 666)).toBe(2);
  });
});
