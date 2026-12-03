import React from 'react';
import { render } from '@testing-library/react';
import type { Token } from '@/types';
import { mockEnv } from '@/test-utils/env';

// Stub the visually-heavy children (maplibre map / canvas background / weather
// badge) — irrelevant to the navigation-URL wiring under test.
jest.mock('../../map', () => ({ StaticMap: () => null }));
jest.mock('../CollectionItemBackground', () => ({ CollectionItemBackground: () => null }));
jest.mock('../MintInfoBadge', () => ({ MintInfoBadge: () => null }));

import { CollectionItem } from '../CollectionItem';

const REAL = '0x1111111111111111111111111111111111111111';
const ZERO = '0x0000000000000000000000000000000000000000';

function makeToken(): Token {
  return {
    id: '1',
    tokenId: '123',
    owner: { id: '0xowner', address: '0xowner' },
    latitude: '35000000',
    longitude: '139000000',
    elevation: '10',
    quadrant: 0,
    colorIndex: '0',
    treeId: '5',
    generation: '0',
    tree: { id: '5', treeId: '5', maxGeneration: '0', totalTokens: '1' },
    treeIndex: '0',
    h3r6: '',
    h3r8: '',
    h3r10: '',
    h3r12: '',
    message: 'hello',
    refCount: '0',
    totalDistance: '0',
    maxChildDistance: '0',
    createdAt: '1700000000',
    blockNumber: '1',
    transactionHash: '0xhash',
  } as unknown as Token;
}

describe('CollectionItem navigation URL', () => {
  let restore: () => void;
  afterEach(() => restore?.());

  it('builds the item link from the configured Polygon chain + env contract', () => {
    restore = mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
    const { container } = render(<CollectionItem token={makeToken()} />);
    const href = container.querySelector('a.collection-item__fusen-link')?.getAttribute('href');
    expect(href).toBe(`/en/item/polygon/${REAL}/123`);
    expect(href).not.toContain(ZERO);
  });
});

describe('CollectionItem note', () => {
  let restore: () => void;
  afterEach(() => restore?.());

  it("reads like the map's note: the link names the message and tree position, the note shows it", () => {
    restore = mockEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: REAL });
    const token = { ...makeToken(), treeId: '12', treeIndex: '3' } as Token;
    const { container } = render(<CollectionItem token={token} />);
    const link = container.querySelector('a.collection-item__fusen-link')!;
    expect(link.getAttribute('aria-label')).toBe('View details: hello (Tree #12 - #3 / 999)');
    // The index is zero-padded like the card's own '#003'; the spoken name keeps the number
    expect(link.textContent).toContain('#12 - #003 / 999');
    // The note inside is decorative: no live region inside the link
    expect(link.querySelector('[aria-live]')).toBeNull();
  });
});
