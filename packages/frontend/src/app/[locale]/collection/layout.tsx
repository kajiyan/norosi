import type { Metadata, ResolvingMetadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

export async function generateMetadata(
  { params }: { params: Promise<{ locale: string }> },
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { locale: requested } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  const href = '/collection';
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  return {
    title: t('collection.title'),
    description: t('collection.description'),
    alternates: { canonical: languages[locale], languages },
    // The site-wide card from the root layout, with og:url pointed at this page.
    openGraph: { ...(await parent).openGraph, url: languages[locale] },
  };
}

export default function CollectionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
