import type { Metadata, Viewport } from 'next';
import { hasLocale } from 'next-intl';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

// Every map URL (/, /@lat,lng,zoom) serves the same client-rendered map, so all of them
// name the home page as canonical: coordinate URLs are endless and have no content of
// their own. og:url (root layout) is the home page too. Titles come from the root layout.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale: requested } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const href = '/';
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  return { alternates: { canonical: languages[locale], languages } };
}

export const viewport: Viewport = {
  viewportFit: 'cover',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#0a0a0a',
};

export default function MapLayout({ children }: { children: React.ReactNode }) {
  return children;
}
