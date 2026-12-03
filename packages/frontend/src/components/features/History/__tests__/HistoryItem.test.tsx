import React from 'react';
import { render } from '@testing-library/react';
import { HistoryItem } from '../HistoryItem';
import { mockEnv } from '@/test-utils/env';

// #175 regression guard: the rendered item link must resolve its contract from
// the configured deployment (NEXT_PUBLIC_*), never the placeholder zero address.
const REAL = '0x1111111111111111111111111111111111111111';
const ZERO = '0x0000000000000000000000000000000000000000';

describe('HistoryItem navigation URL', () => {
  let restore: () => void;
  afterEach(() => restore?.());

  function hrefOf(container: HTMLElement): string | null {
    return container.querySelector('a.history-item-link')?.getAttribute('href') ?? null;
  }

  it('uses the configured Polygon chain + env contract on mainnet', () => {
    restore = mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
    const { container } = render(<HistoryItem tokenId={1} blockchainTokenId="123" msg="hi" />);
    const href = hrefOf(container);
    expect(href).toBe(`/en/item/polygon/${REAL}/123`);
    expect(href).not.toContain(ZERO);
  });

  it('uses amoy on the Amoy deployment', () => {
    restore = mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
    const { container } = render(<HistoryItem tokenId={2} blockchainTokenId="456" msg="hi" />);
    expect(hrefOf(container)).toBe(`/en/item/amoy/${REAL}/456`);
  });
});
