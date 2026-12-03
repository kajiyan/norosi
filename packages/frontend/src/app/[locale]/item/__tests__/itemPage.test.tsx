/**
 * Wiring tests for the item route's security boundary: BOTH `ItemPage` and
 * `generateMetadata` must run route params through
 * `resolveActiveItemNftReference` (the resolver itself is unit-tested in
 * lib/chain/__tests__/activeNftReference.test.ts — here we prove the route
 * actually calls it and passes ONLY canonical values downstream).
 */

import type { ResolvingMetadata } from 'next';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';
import { mockEnv } from '@/test-utils/env';

const NOT_FOUND = new Error('NEXT_NOT_FOUND (test sentinel)');
class RedirectSentinel extends Error {
  constructor(public readonly url: string) {
    super(`NEXT_REDIRECT ${url} (test sentinel)`);
  }
}
jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => {
    throw NOT_FOUND;
  }),
  // The page must use the TEMPORARY redirect: a permanent one would be cached, and a
  // cutover that is rolled back swaps which address is the legacy one.
  redirect: jest.fn((url: string) => {
    throw new RedirectSentinel(url);
  }),
  permanentRedirect: jest.fn(() => {
    throw new Error('the legacy redirect must not be permanent');
  }),
}));

// One legacy contract on Amoy, as a contract cutover would list it (the shipped
// list is empty until then).
const LEGACY_CONTRACT = '0x2222222222222222222222222222222222222222';
jest.mock('@/constants', () => ({
  ...jest.requireActual('@/constants'),
  LEGACY_CONTRACT_ADDRESSES: { 80002: ['0x2222222222222222222222222222222222222222'] },
}));

// Stub the heavy client tree — the wiring test only inspects the element the
// route returns, never renders it.
jest.mock('@/components/features/ItemDetail', () => ({
  ItemDetailPage: jest.fn(() => null),
}));

import ItemPage, { generateMetadata } from '../[chain]/[address]/[tokenId]/page';

// The root card Next resolves for child segments (not under test here).
const parent = Promise.resolve({ openGraph: null }) as unknown as ResolvingMetadata;
import { ItemDetailPage } from '@/components/features/ItemDetail';
import { OG_RENDER_VERSION } from '@/lib/og/version';

const AMOY_CONTRACT = '0xE6039D476D85098A61Fc7aB60aB78439852C5B83';
const FOREIGN_ADDRESS = '0x1111111111111111111111111111111111111111';
const LAT = BigInt(10) ** BigInt(10);
const TOKYO_ID = (BigInt(35_678_900) * LAT + BigInt(139_770_000)).toString();

const paramsOf = (chain: string, address: string, tokenId: string, locale = 'en') => ({
  params: Promise.resolve({ locale, chain, address, tokenId }),
});

describe('item route security wiring', () => {
  const restoreFns: Array<() => void> = [];
  beforeEach(() => {
    restoreFns.push(
      mockEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: AMOY_CONTRACT }),
    );
  });
  afterEach(() => {
    while (restoreFns.length) restoreFns.pop()!();
    jest.clearAllMocks();
  });

  describe('ItemPage', () => {
    it('404s a foreign contract address (spoof vector)', async () => {
      await expect(ItemPage(paramsOf('amoy', FOREIGN_ADDRESS, TOKYO_ID))).rejects.toBe(NOT_FOUND);
    });

    it('404s a non-active chain', async () => {
      await expect(ItemPage(paramsOf('polygon', AMOY_CONTRACT, TOKYO_ID))).rejects.toBe(NOT_FOUND);
    });

    it('404s a non-canonical tokenId (leading zero)', async () => {
      await expect(ItemPage(paramsOf('amoy', AMOY_CONTRACT, `0${TOKYO_ID}`))).rejects.toBe(
        NOT_FOUND,
      );
    });

    it('404s a structurally invalid tokenId', async () => {
      await expect(ItemPage(paramsOf('amoy', AMOY_CONTRACT, '999999999999999999999'))).rejects.toBe(
        NOT_FOUND,
      );
    });

    it('passes ONLY the canonical nftReference to ItemDetailPage (never raw route params)', async () => {
      // Raw params use non-canonical casing — the element must carry active
      // deployment values, proving no raw pass-through path exists.
      const element = await ItemPage(paramsOf('AMOY', AMOY_CONTRACT.toLowerCase(), TOKYO_ID));
      expect(element.type).toBe(ItemDetailPage);
      const props = element.props as { nftReference: ActiveNftReference };
      expect(Object.keys(props)).toEqual(['nftReference']);
      expect(props.nftReference).toEqual({
        chainId: 80002,
        hexChainId: '0x13882',
        chainSlug: 'amoy',
        chainLabel: 'Polygon Amoy',
        contractAddress: AMOY_CONTRACT,
        tokenId: TOKYO_ID,
      });
    });
  });

  describe('legacy contract → temporary (307) redirect to the active contract (Issue #426)', () => {
    it('ItemPage redirects a legacy-contract URL to the same tokenId on the active contract', async () => {
      await expect(
        ItemPage(paramsOf('amoy', LEGACY_CONTRACT, TOKYO_ID, 'ja')),
      ).rejects.toMatchObject({ url: `/item/amoy/${AMOY_CONTRACT}/${TOKYO_ID}` });
      expect(ItemDetailPage).not.toHaveBeenCalled();
    });

    it('keeps the non-default locale prefix on the redirect target', async () => {
      await expect(
        ItemPage(paramsOf('amoy', LEGACY_CONTRACT, TOKYO_ID, 'en')),
      ).rejects.toMatchObject({ url: `/en/item/amoy/${AMOY_CONTRACT}/${TOKYO_ID}` });
    });

    it('generateMetadata redirects too (no metadata is built for the old contract)', async () => {
      await expect(
        generateMetadata(paramsOf('amoy', LEGACY_CONTRACT, TOKYO_ID, 'ja'), parent),
      ).rejects.toMatchObject({ url: `/item/amoy/${AMOY_CONTRACT}/${TOKYO_ID}` });
    });

    it('still 404s a legacy contract with an invalid tokenId, and any unlisted contract', async () => {
      await expect(ItemPage(paramsOf('amoy', LEGACY_CONTRACT, `0${TOKYO_ID}`))).rejects.toBe(
        NOT_FOUND,
      );
      await expect(ItemPage(paramsOf('amoy', FOREIGN_ADDRESS, TOKYO_ID))).rejects.toBe(NOT_FOUND);
    });
  });

  describe('generateMetadata', () => {
    it('404s the same invalid routes as the page body (no genuine-looking OG preview)', async () => {
      await expect(
        generateMetadata(paramsOf('amoy', FOREIGN_ADDRESS, TOKYO_ID), parent),
      ).rejects.toBe(NOT_FOUND);
      await expect(
        generateMetadata(paramsOf('polygon', AMOY_CONTRACT, TOKYO_ID), parent),
      ).rejects.toBe(NOT_FOUND);
      await expect(
        generateMetadata(paramsOf('amoy', AMOY_CONTRACT, `0${TOKYO_ID}`), parent),
      ).rejects.toBe(NOT_FOUND);
    });

    it('builds metadata from the canonical tokenId for a valid route', async () => {
      const metadata = await generateMetadata(paramsOf('amoy', AMOY_CONTRACT, TOKYO_ID), parent);
      expect(metadata.title).toBe(`Token ${TOKYO_ID}`);
      expect(metadata.openGraph?.title).toBe(`NOROSI ${TOKYO_ID}`);
    });

    it('scopes the public OG image URL to the contract (a replacement contract reuses tokenIds)', async () => {
      const metadata = await generateMetadata(paramsOf('amoy', AMOY_CONTRACT, TOKYO_ID), parent);
      const expected = `/api/og/${TOKYO_ID}?v=${OG_RENDER_VERSION}-e6039d47`;
      expect(metadata.openGraph?.images).toEqual([{ url: expected, width: 1200, height: 630 }]);
      expect(metadata.twitter?.images).toEqual([expected]);
    });
  });
});
