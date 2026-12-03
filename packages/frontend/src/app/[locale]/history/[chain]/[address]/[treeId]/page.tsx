import type { Metadata, ResolvingMetadata } from 'next';
import { isAddress } from 'viem';
import { notFound } from 'next/navigation';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { HistoryPageContent } from '@/components/features/HistoryPage';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';
import { buildHistoryUrl } from '@/lib/chain/tokenUrls';

interface PageProps {
  params: Promise<{
    locale: string;
    chain: string;
    address: string;
    treeId: string;
  }>;
}

export async function generateMetadata(
  { params }: PageProps,
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { locale: requested, treeId } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  // The page renders by treeId alone, so every chain/address variant is the same page:
  // name the active deployment's URL, the one every internal link uses.
  const href = buildHistoryUrl(treeId);
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  return {
    title: t('history.title', { treeId }),
    description: t('history.description', { treeId }),
    alternates: { canonical: languages[locale], languages },
    // The site-wide card from the root layout, with og:url pointed at this page.
    openGraph: { ...(await parent).openGraph, url: languages[locale] },
  };
}

/**
 * treeId のバリデーション
 * 有効な非負整数であることを確認
 */
function isValidTreeId(treeId: string): boolean {
  const parsed = parseInt(treeId, 10);
  return (
    !isNaN(parsed) &&
    parsed >= 0 &&
    parsed <= Number.MAX_SAFE_INTEGER &&
    treeId === parsed.toString()
  );
}

export default async function HistoryPage({ params }: PageProps) {
  const { chain, address, treeId } = await params;

  // Validate Ethereum address format
  if (!isAddress(address)) {
    notFound();
  }

  // Validate treeId format
  if (!isValidTreeId(treeId)) {
    notFound();
  }

  return <HistoryPageContent treeId={treeId} chain={chain} address={address} />;
}
