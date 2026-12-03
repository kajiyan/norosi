import type { Metadata, ResolvingMetadata } from 'next';
import { getAddress, isAddress } from 'viem';
import { notFound } from 'next/navigation';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { CollectionPage } from '@/components/features/CollectionPage';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

interface PageProps {
  params: Promise<{ locale: string; address: string }>;
}

export async function generateMetadata(
  { params }: PageProps,
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { locale: requested, address: requestedAddress } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  // Every casing of an address renders the same collection, so all of them name one
  // canonical URL: the EIP-55 checksum form, as the item page's contract address does.
  const address = isAddress(requestedAddress) ? getAddress(requestedAddress) : requestedAddress;
  const short = `${address.slice(0, 6)}\u2026${address.slice(-4)}`;
  const href = `/collection/${address}`;
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  const description = t('collectionAddress.description', { address: short });
  return {
    title: t('collectionAddress.title', { address: short }),
    description,
    alternates: { canonical: languages[locale], languages },
    // Next replaces a parent's openGraph wholesale, so keep the inherited card (locale,
    // alternate locale, site name, image) and override only this page's fields.
    openGraph: {
      ...(await parent).openGraph,
      title: t('collectionAddress.ogTitle', { address: short }),
      description,
      url: languages[locale],
    },
  };
}

export default async function AddressCollectionPage({ params }: PageProps) {
  const { address } = await params;

  // Validate Ethereum address format
  if (!isAddress(address)) {
    notFound();
  }

  return <CollectionPage address={address} />;
}
