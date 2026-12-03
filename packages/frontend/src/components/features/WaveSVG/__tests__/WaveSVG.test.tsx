import { render } from '@testing-library/react';
import { WaveSVG } from '../WaveSVG';

/**
 * colorIndex 13 = "no weather recorded" (the signer's value when the weather could not be
 * fetched). The V1 on-chain image drew it as a still image without smoke and this component
 * hid its waves to match; the V2 image (Fumi.sol) draws it like any other token, in grey.
 */
describe('WaveSVG — a token without a recorded weather (colorIndex 13)', () => {
  const waves = (colorIndex: number, refCount: number) =>
    render(
      <WaveSVG
        tokenId="351899220136904816"
        colorIndex={colorIndex}
        refCount={refCount}
        parentRefCount={0}
        hasParent
      />,
    ).container;

  it.each([
    [0, 3],
    [7, 5],
    [250, 12],
  ])('shows its smoke: %i relays → %i waves, same as a token with weather', (refCount, n) => {
    const none = waves(13, refCount);
    const cloudy = waves(2, refCount);
    expect(none.querySelectorAll('.wave-svg__main path')).toHaveLength(n);
    expect(none.querySelectorAll('.wave-svg__parent path').length).toBeGreaterThan(0);
    // The same paths as a token with weather: only the colour differs.
    const d = (c: HTMLElement) =>
      Array.from(c.querySelectorAll('.wave-svg__main path')).map((p) => p.getAttribute('d'));
    expect(d(none)).toEqual(d(cloudy));
  });

  it('is drawn in its own grey, with no still-image mode left', () => {
    const none = waves(13, 7);
    expect(none.innerHTML.toUpperCase()).toContain('#B2B2B2');
    expect(none.querySelector('.wave-svg--static')).toBeNull();
  });
});
