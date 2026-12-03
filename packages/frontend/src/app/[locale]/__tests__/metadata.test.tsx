/**
 * @jest-environment node
 */
/**
 * SEO metadata per locale: English stays byte-identical to the literals it replaced,
 * Japanese comes from the ja catalog, and every indexable page names its own canonical
 * and hreflang alternates (x-default = the default locale's unprefixed URL).
 *
 * Keep this file .tsx. tsconfig includes every .ts file before any .tsx file, so a .ts
 * test importing the root layout loads @next/third-parties' `Window.dataLayer: Object[]`
 * ahead of src/lib/analytics/types.ts, and a cold typecheck (CI, next build) fails.
 */
import type { ResolvingMetadata } from 'next';
import ja from '@/i18n/messages/ja/Metadata.json';
import { mockEnv } from '@/test-utils/env';

// Only generateMetadata is under test; keep the client trees out.
jest.mock('@next/third-parties/google', () => ({ GoogleTagManager: () => null }));
jest.mock('@/lib/providers', () => ({ Providers: () => null }));
jest.mock('@/components/layout', () => ({ ClientLayout: () => null }));
jest.mock('@/components/features/CollectionPage', () => ({ CollectionPage: () => null }));
jest.mock('@/components/features/ItemDetail', () => ({ ItemDetailPage: () => null }));
jest.mock('@/components/features/HistoryPage', () => ({ HistoryPageContent: () => null }));

import { generateMetadata as rootMetadata } from '../layout';
import { generateMetadata as mapMetadata } from '../[[...coords]]/layout';
import { generateMetadata as collectionMetadata } from '../collection/layout';
import { generateMetadata as addressMetadata } from '../collection/[address]/page';
import { generateMetadata as itemMetadata } from '../item/[chain]/[address]/[tokenId]/page';
import { generateMetadata as historyMetadata } from '../history/[chain]/[address]/[treeId]/page';
import { generateMetadata as privacyMetadata } from '../privacy/page';

const AMOY_CONTRACT = '0xE6039D476D85098A61Fc7aB60aB78439852C5B83';
const TOKYO_ID = (BigInt(35_678_900) * BigInt(10) ** BigInt(10) + BigInt(139_770_000)).toString();
const WALLET = '0x1234567890abcdef1234567890abcdef1234abcd';
// The collection page names the EIP-55 form of whatever casing was requested.
const WALLET_CHECKSUM = '0x1234567890AbCdef1234567890abCDEf1234abCd';
const SHORT = '0x1234…abCd';

const SITE_TITLE = 'NOROSI';
const SITE_DESCRIPTION =
  'Light smoke signals on a shared world map. Leave your words where you stand, relay the signals you can see, and grow art together in NOROSI.';

const props = <T extends object>(locale: string, rest = {} as T) => ({
  params: Promise.resolve({ locale, ...rest }),
});
// The root layout's resolved card, as Next passes it to child segments.
const PARENT_OG = { type: 'website', siteName: 'NOROSI', url: 'https://norosi.xyz' };
const parent = Promise.resolve({ openGraph: PARENT_OG }) as unknown as ResolvingMetadata;
const JA_PARENT_OG = { ...PARENT_OG, locale: 'ja_JP', alternateLocale: ['en_US'] };
const jaParent = Promise.resolve({ openGraph: JA_PARENT_OG }) as unknown as ResolvingMetadata;
const fill = (message: string, value: string) => message.replace(/\{\w+\}/, value);

let restoreEnv: () => void;
beforeAll(() => {
  restoreEnv = mockEnv({
    NEXT_PUBLIC_CHAIN_ID: '80002',
    NEXT_PUBLIC_CONTRACT_ADDRESS: AMOY_CONTRACT,
  });
});
afterAll(() => restoreEnv());

describe('root layout', () => {
  it('en: the site card is titled NOROSI; the non-text fields are unchanged', async () => {
    expect(await rootMetadata(props('en'))).toEqual({
      title: { default: SITE_TITLE, template: '%s | NOROSI' },
      description: SITE_DESCRIPTION,
      metadataBase: new URL('https://norosi.xyz'),
      openGraph: {
        type: 'website',
        siteName: 'NOROSI',
        title: SITE_TITLE,
        description: SITE_DESCRIPTION,
        url: '/en', // English lives under /en once Japanese is the default
        images: [{ url: '/og-image.jpg', width: 1200, height: 630, alt: SITE_TITLE }],
        locale: 'en_US',
        alternateLocale: ['ja_JP'],
      },
      twitter: {
        card: 'summary_large_image',
        title: SITE_TITLE,
        description: 'Light smoke signals on a shared world map and grow art together.',
        images: ['/og-image.jpg'],
      },
      icons: {
        icon: [
          { url: '/favicon.ico', sizes: 'any' },
          { url: '/icon.svg', type: 'image/svg+xml' },
        ],
        apple: '/apple-touch-icon.png',
      },
      manifest: '/site.webmanifest',
    });
  });

  it('ja is Japanese, with ja_JP, the / home as og:url and the Japanese manifest', async () => {
    const metadata = await rootMetadata(props('ja'));
    expect(metadata.title).toEqual({ default: ja.site.title, template: '%s | NOROSI' });
    expect(metadata.description).toBe(ja.site.description);
    expect(metadata.openGraph).toMatchObject({
      title: ja.site.title,
      description: ja.site.description,
      url: '/',
      images: [{ alt: ja.site.title }],
      locale: 'ja_JP',
      alternateLocale: ['en_US'],
    });
    expect(metadata.twitter).toMatchObject({
      title: ja.site.title,
      description: ja.site.twitterDescription,
    });
    expect(metadata.manifest).toBe('/site.ja.webmanifest');
  });

  it('sets no canonical (it would apply to every page)', async () => {
    expect((await rootMetadata(props('ja'))).alternates).toBeUndefined();
  });
});

describe('pages: English is byte-identical', () => {
  it.each([
    [
      'collection',
      () => collectionMetadata(props('en'), parent),
      'Collection',
      'Browse your NOROSI NFT collection. View minted locations and their network connections.',
    ],
    [
      'collection/[address]',
      () => addressMetadata(props('en', { address: WALLET }), parent),
      `Collection — ${SHORT}`,
      `Explore NOROSI NFTs owned by ${SHORT}.`,
    ],
    [
      'item',
      () =>
        itemMetadata(
          props('en', { chain: 'amoy', address: AMOY_CONTRACT, tokenId: TOKYO_ID }),
          parent,
        ),
      `Token ${TOKYO_ID}`,
      `NOROSI NFT ${TOKYO_ID} — coordinates, elevation, generation, and network references on-chain.`,
    ],
    [
      'history',
      () =>
        historyMetadata(
          props('en', { chain: 'amoy', address: AMOY_CONTRACT, treeId: '3' }),
          parent,
        ),
      'Reference Tree 3',
      'Explore the reference lineage and network graph of NOROSI token tree 3.',
    ],
    [
      'privacy',
      () => privacyMetadata(props('en'), parent),
      'Privacy Policy',
      'NOROSI Privacy Policy: how the production service handles location, wallet, blockchain, analytics, and related data.',
    ],
  ])('%s', async (_, load, title, description) => {
    const metadata = await load();
    expect(metadata.title).toBe(title);
    expect(metadata.description).toBe(description);
  });

  it("collection/[address] keeps its og:title ('s possessive survives ICU)", async () => {
    const metadata = await addressMetadata(props('en', { address: WALLET }), parent);
    expect(metadata.openGraph?.title).toBe(`${SHORT}'s NOROSI Collection`);
  });
});

describe('pages: Japanese', () => {
  it.each([
    ['collection', () => collectionMetadata(props('ja'), parent), ja.collection],
    [
      'collection/[address]',
      () => addressMetadata(props('ja', { address: WALLET }), jaParent),
      {
        title: fill(ja.collectionAddress.title, SHORT),
        description: fill(ja.collectionAddress.description, SHORT),
      },
    ],
    [
      'item',
      () =>
        itemMetadata(
          props('ja', { chain: 'amoy', address: AMOY_CONTRACT, tokenId: TOKYO_ID }),
          jaParent,
        ),
      { title: fill(ja.item.title, TOKYO_ID), description: fill(ja.item.description, TOKYO_ID) },
    ],
    [
      'history',
      () =>
        historyMetadata(
          props('ja', { chain: 'amoy', address: AMOY_CONTRACT, treeId: '3' }),
          parent,
        ),
      { title: fill(ja.history.title, '3'), description: fill(ja.history.description, '3') },
    ],
    ['privacy', () => privacyMetadata(props('ja'), parent), ja.privacy],
  ])('%s', async (_, load, expected) => {
    const metadata = await load();
    expect({ title: metadata.title, description: metadata.description }).toEqual(expected);
    expect(metadata.title).toMatch(/[ぁ-んァ-ヶ]/);
  });
});

describe('canonical and hreflang', () => {
  it('home: every map URL names the home page', async () => {
    const languages = { ja: '/', en: '/en', 'x-default': '/' };
    expect((await mapMetadata(props('en'))).alternates).toEqual({ canonical: '/en', languages });
    expect((await mapMetadata(props('ja'))).alternates).toEqual({ canonical: '/', languages });
  });

  it('nested page: its own path per locale, og:url included, root card kept', async () => {
    const languages = { ja: '/privacy', en: '/en/privacy', 'x-default': '/privacy' };
    const en = await privacyMetadata(props('en'), parent);
    const jaMeta = await privacyMetadata(props('ja'), parent);
    expect(en.alternates).toEqual({ canonical: '/en/privacy', languages });
    expect(jaMeta.alternates).toEqual({ canonical: '/privacy', languages });
    expect(en.openGraph).toEqual({ ...PARENT_OG, url: '/en/privacy' });
    expect(jaMeta.openGraph).toEqual({ ...PARENT_OG, url: '/privacy' });
  });

  it('item: built from the canonical reference, never the raw params', async () => {
    const path = `/item/amoy/${AMOY_CONTRACT}/${TOKYO_ID}`;
    const metadata = await itemMetadata(
      props('ja', { chain: 'AMOY', address: AMOY_CONTRACT.toLowerCase(), tokenId: TOKYO_ID }),
      jaParent,
    );
    expect(metadata.alternates).toEqual({
      canonical: path,
      languages: { ja: path, en: `/en${path}`, 'x-default': path },
    });
    expect(metadata.openGraph?.url).toBe(path);
  });

  it('history: the active deployment URL, whatever chain/address the request named', async () => {
    const path = `/history/amoy/${AMOY_CONTRACT}/3`;
    const metadata = await historyMetadata(
      props('en', { chain: 'polygon', address: WALLET, treeId: '3' }),
      parent,
    );
    expect(metadata.alternates).toEqual({
      canonical: `/en${path}`,
      languages: { ja: path, en: `/en${path}`, 'x-default': path },
    });
  });

  it.each([
    ['collection', () => collectionMetadata(props('en'), parent)],
    ['collection/[address]', () => addressMetadata(props('en', { address: WALLET }), parent)],
    [
      'history',
      () =>
        historyMetadata(
          props('en', { chain: 'amoy', address: AMOY_CONTRACT, treeId: '3' }),
          parent,
        ),
    ],
  ])('%s: og:url matches the canonical', async (_, load) => {
    const metadata = await load();
    expect(metadata.alternates?.canonical).toBeTruthy();
    expect(metadata.openGraph?.url).toBe(metadata.alternates?.canonical);
  });

  it('collection/[address]: every casing of the address names the checksum URL', async () => {
    const path = `/collection/${WALLET_CHECKSUM}`;
    // An all-upper-case address fails viem's strict checksum test, so that page 404s.
    const casings = [WALLET, WALLET_CHECKSUM];
    for (const address of casings) {
      const metadata = await addressMetadata(props('en', { address }), parent);
      expect(metadata.alternates).toEqual({
        canonical: `/en${path}`,
        languages: { ja: path, en: `/en${path}`, 'x-default': path },
      });
    }
  });

  it.each([
    ['collection/[address]', () => addressMetadata(props('ja', { address: WALLET }), jaParent)],
    [
      'item',
      () =>
        itemMetadata(
          props('ja', { chain: 'amoy', address: AMOY_CONTRACT, tokenId: TOKYO_ID }),
          jaParent,
        ),
    ],
  ])(
    '%s keeps the inherited card (og:locale, site name) and sets its own fields',
    async (_, load) => {
      const metadata = await load();
      expect(metadata.openGraph).toMatchObject({
        type: 'website',
        siteName: 'NOROSI',
        locale: 'ja_JP',
        alternateLocale: ['en_US'],
        url: metadata.alternates?.canonical,
        description: metadata.description,
      });
      expect(metadata.openGraph?.title).not.toBe(JA_PARENT_OG.siteName);
    },
  );
});
