import type { Metadata, ResolvingMetadata } from 'next';
import { notFound } from 'next/navigation';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { ItemDetailPage } from '@/components/features/ItemDetail';
import { getPathname, redirect } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';
import {
  type ActiveNftReference,
  resolveActiveItemNftReference,
  resolveLegacyItemRedirectPath,
} from '@/lib/chain/activeNftReference';
import { ogImageUrlVersion } from '@/lib/og/version';

interface PageProps {
  params: Promise<{
    locale: string;
    chain: string;
    address: string;
    tokenId: string;
  }>;
}

/**
 * Bind the route params to the ACTIVE deployment, or leave the route.
 *
 * - Active contract → the canonical reference.
 * - A listed legacy contract (its tokens were re-minted 1:1 into the active one)
 *   → redirect to the same tokenId under the active contract, so the old contract's
 *   on-chain `external_url` keeps working after a contract cutover (Issue #426).
 *   A TEMPORARY redirect (307), on purpose: a permanent one is cached by browsers and
 *   crawlers, and a cutover can be rolled back (ROLLBACK.md §3.9) — the roles then swap,
 *   and a cached "old → new" would bounce against the new "new → old" forever.
 * - Anything else (foreign contract, non-active chain, bad tokenId) → 404.
 */
function resolveItemRoute(
  requestedLocale: string,
  chain: string,
  address: string,
  tokenId: string,
): ActiveNftReference {
  const nftReference = resolveActiveItemNftReference(chain, address, tokenId);
  if (nftReference) return nftReference;

  const legacyHref = resolveLegacyItemRedirectPath(chain, address, tokenId);
  if (legacyHref) {
    const locale = hasLocale(routing.locales, requestedLocale)
      ? requestedLocale
      : routing.defaultLocale;
    redirect({ href: legacyHref, locale });
  }
  notFound();
}

export async function generateMetadata(
  { params }: PageProps,
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { locale: requested, chain, address, tokenId } = await params;
  // Same active-deployment gate as the page body: token data is looked up by
  // tokenId alone, so without this a crafted chain/address URL would still get
  // a genuine-looking NOROSI title + OG image in link previews even though the
  // page itself 404s. (Deployment misconfiguration throws instead of 404ing —
  // see resolveActiveItemNftReference.)
  const nftReference = resolveItemRoute(requested, chain, address, tokenId);

  // Version the public OG URL so browser/social/CDN caches refetch after a renderer
  // change or a contract cutover instead of serving a stale PNG from an immutable URL
  // (#184; see ogImageUrlVersion).
  const ogImageUrl = `/api/og/${nftReference.tokenId}?v=${ogImageUrlVersion(nftReference.contractAddress)}`;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  // Canonical values only (never the raw params), like the page body.
  const href = `/item/${nftReference.chainSlug}/${nftReference.contractAddress}/${nftReference.tokenId}`;
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  const description = t('item.description', { tokenId: nftReference.tokenId });
  return {
    title: t('item.title', { tokenId: nftReference.tokenId }),
    description,
    alternates: { canonical: languages[locale], languages },
    // Next replaces a parent's openGraph wholesale, so keep the inherited card (locale,
    // alternate locale, site name) and override only this token's fields.
    openGraph: {
      ...(await parent).openGraph,
      title: `NOROSI ${nftReference.tokenId}`,
      description,
      url: languages[locale],
      images: [{ url: ogImageUrl, width: 1200, height: 630 }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `NOROSI ${nftReference.tokenId}`,
      images: [ogImageUrl],
    },
  };
}

export default async function ItemPage({ params }: PageProps) {
  const { locale, chain, address, tokenId } = await params;

  // Bind the route params to the ACTIVE deployment (canonical chain slug,
  // contract address, token id — replaces the old format-only isAddress /
  // numeric checks). Mismatches — foreign contracts, non-active chains,
  // non-canonical or structurally-invalid token ids — 404 here, so the client
  // tree only ever sees verified values.
  const nftReference = resolveItemRoute(locale, chain, address, tokenId);

  return <ItemDetailPage nftReference={nftReference} />;
}
