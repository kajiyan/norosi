import { Link } from '@/i18n/navigation';
import { useTranslations } from 'next-intl';
import { getLayoutPadding } from '@/constants/layout';

/** 404 for notFound() inside a locale (unknown token, address or tree). */
export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <main
      style={getLayoutPadding()}
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-stone-100 px-4 text-center text-stone-600"
    >
      <h1 className="text-[20px] font-bold leading-none text-stone-800">{t('title')}</h1>
      <p className="text-sm">{t('description')}</p>
      <Link href="/" className="text-sm underline underline-offset-2">
        {t('backHome')}
      </Link>
    </main>
  );
}
