// Import SSR polyfills FIRST to mock browser APIs for server-side rendering
import '@/lib/ssr-polyfills';
import { GoogleTagManager } from '@next/third-parties/google';
import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Inter, Geist_Mono } from 'next/font/google';
import localFont from 'next/font/local';
import '../globals.css';
import { Providers } from '@/lib/providers';
import { ClientLayout } from '@/components/layout';
import { clientMessages } from '@/i18n/messages';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin'],
  display: 'swap',
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
  display: 'swap',
});

// Subset font for date/time display (7.8KB, contains only datetime characters)
const robotoCondensedDateTime = localFont({
  src: '../fonts/RobotoCondensed-DateTime.woff2',
  variable: '--font-datetime',
  display: 'swap',
});

// Norosi weather icon font (3.9KB, contains weather icons U+E900-U+E90C)
const norosiIcon = localFont({
  src: '../fonts/Norosi-Regular.woff2',
  variable: '--font-norosi-icon',
  display: 'swap',
});

// Every page depends on the request's locale. CloudFront caches only responses that
// carry s-maxage and its cache key has no cookie or Accept-Language, so no page under
// [locale] may be static.
export const dynamic = 'force-dynamic';

const OG_LOCALE = { ja: 'ja_JP', en: 'en_US' } as const;

// Social scrapers cache an image by its URL: give it a new one (`?v=N`) whenever
// public/og-image.jpg changes. JPEG, not PNG: the textured illustration is ~150 KB as a
// q90 JPEG against ~900 KB as PNG, and some scrapers drop images over ~300 KB.
const OG_IMAGE = '/og-image.jpg';

// No `alternates` here: a canonical in the root layout would apply to every page. Each
// indexable page sets its own canonical and hreflang links.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale: requested } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  return {
    title: {
      default: t('site.title'),
      template: '%s | NOROSI',
    },
    description: t('site.description'),
    metadataBase: new URL('https://norosi.xyz'),
    openGraph: {
      type: 'website',
      siteName: 'NOROSI',
      title: t('site.title'),
      description: t('site.description'),
      // The home page, which is the canonical of every map URL. Pages with a canonical of
      // their own point og:url at it.
      url: getPathname({ href: '/', locale }),
      images: [
        {
          url: OG_IMAGE,
          width: 1200,
          height: 630,
          alt: t('site.title'),
        },
      ],
      locale: OG_LOCALE[locale],
      alternateLocale: routing.locales.filter((l) => l !== locale).map((l) => OG_LOCALE[l]),
    },
    twitter: {
      card: 'summary_large_image',
      title: t('site.title'),
      description: t('site.twitterDescription'),
      images: [OG_IMAGE],
    },
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/icon.svg', type: 'image/svg+xml' },
      ],
      apple: '/apple-touch-icon.png',
    },
    manifest: locale === 'ja' ? '/site.ja.webmanifest' : '/site.webmanifest',
  };
}

// Note: `viewportFit: 'cover'` is intentionally NOT set at the root.
// It is scoped to the AR/Map page-level layouts only, because non-gesture
// routes (collection, item, history, privacy) use fixed `px-N` containers
// that would clip into the iPhone landscape notch / Dynamic Island once
// `cover` puts content into the unsafe area. Adding side safe-area padding
// to every text-centric container is out of scope here; keep these routes
// on the browser default (`auto`) so the OS positions content inside the
// safe area and renders status-bar gradients itself.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0a0a0a',
};

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  return (
    <html
      lang={locale}
      className={`${inter.variable} ${geistMono.variable} ${robotoCondensedDateTime.variable} ${norosiIcon.variable}`}
    >
      {process.env.NEXT_PUBLIC_GTM_ID && (
        <GoogleTagManager gtmId={process.env.NEXT_PUBLIC_GTM_ID} />
      )}
      <body className="antialiased">
        <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
          <Providers>
            <ClientLayout>{children}</ClientLayout>
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
