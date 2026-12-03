import type { Metadata, ResolvingMetadata } from 'next';
import { hasLocale, useLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getPathname } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';
import { getLayoutPadding } from '@/constants/layout';
import { PrivacyContentEn } from './PrivacyContent.en';
import { PrivacyContentJa } from './PrivacyContent.ja';

export async function generateMetadata(
  { params }: { params: Promise<{ locale: string }> },
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { locale: requested } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  const href = '/privacy';
  const languages = {
    ja: getPathname({ href, locale: 'ja' }),
    en: getPathname({ href, locale: 'en' }),
    'x-default': getPathname({ href, locale: routing.defaultLocale }),
  };
  return {
    title: t('privacy.title'),
    description: t('privacy.description'),
    robots: { index: true, follow: true },
    alternates: { canonical: languages[locale], languages },
    // The site-wide card from the root layout, with og:url pointed at this page.
    openGraph: { ...(await parent).openGraph, url: languages[locale] },
  };
}

/**
 * /privacy — public Privacy Policy for the production NOROSI service.
 *
 * A normal, indexable document route (NOT a dialog: no role="dialog", no focus
 * trap, ordinary document scroll): a plain white page under the Header, with the
 * title, the date and the language switch on top (Figma "privacy/ja — A案"). It
 * has no close button; the Header logo and the Bar's Home lead back to the map.
 * The explicit white background keeps it light in dark mode, and
 * getLayoutPadding() keeps the text clear of the fixed Header and the floating Bar.
 *
 * The policy itself is a whole document per locale (PrivacyContent.en.tsx /
 * PrivacyContent.ja.tsx), not per-paragraph message keys.
 */
export default function PrivacyPage() {
  const ja = useLocale() === 'ja';
  return (
    <main style={getLayoutPadding()} className="min-h-screen bg-white">
      <article className="mx-auto flex w-full max-w-[640px] flex-col gap-10 px-6 pb-12 pt-4">
        {ja ? <PrivacyContentJa /> : <PrivacyContentEn />}
      </article>
    </main>
  );
}
