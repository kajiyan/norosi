/**
 * The row under a marker's bar: the tree number for an NFT, and for a temporary signal (no
 * number) a shorter spacer that must stay a tap target. The wrap takes no pointer events
 * (openfreemap.module.css), so a plain spacer would let a tap right above the dot fall
 * through to the map; the spacer's class turns them back on, as the number's does.
 */
import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import MapMarquee from '../MapMarquee';

// jsdom has no ResizeObserver (MapMarquee measures its text with one)
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const marquee = (props: Partial<React.ComponentProps<typeof MapMarquee>>) =>
  render(
    <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
      <MapMarquee text="のろし" width={200} {...props} />
    </NextIntlClientProvider>,
  );

describe('MapMarquee row under the bar', () => {
  it('gives a marker without a number (a temporary signal) a spacer that is a tap target', () => {
    const onActivate = jest.fn();
    const { container } = marquee({ onActivate });
    expect(container.querySelector('.ofm-marquee__num')).toBeNull();
    const spacer = container.querySelector('.ofm-marquee__spacer');
    expect(spacer).not.toBeNull();
    fireEvent.click(spacer!);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('shows the number for an NFT, with no spacer', () => {
    const { container } = marquee({ badgeNumber: 3 });
    expect(container.querySelector('.ofm-marquee__num')?.textContent).toBe('#3');
    expect(container.querySelector('.ofm-marquee__spacer')).toBeNull();
  });
});
