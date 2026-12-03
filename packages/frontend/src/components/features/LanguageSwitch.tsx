'use client';

import { Fragment, type MouseEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/Toast';
import { locales, splitLocale, type Locale } from '@/i18n/config';
import { getPathname, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/cn';
import { hardReplace } from '@/lib/navigation/arBoundary';

/** Each language is named in itself, so the names are never translated. */
const LANGUAGE_NAMES: Record<Locale, string> = { ja: '日本語', en: 'English' };

/** 44px tap target. */
const ITEM = 'inline-flex h-11 min-w-11 items-center justify-center rounded-full';

/**
 * `path` (without a locale prefix) in `locale`. One leading slash, so a crafted `//host`
 * path never turns into a protocol-relative URL.
 */
function localize(path: string, locale: Locale): string {
  return getPathname({ href: path.replace(/^\/+/, '/'), locale });
}

/**
 * This page in `locale`: same path, query (a map URL keeps its position) and hash.
 */
function switchTarget(locale: Locale): string {
  const search = new URLSearchParams(window.location.search).toString();
  const { path } = splitLocale(window.location.pathname);
  return localize(path, locale) + (search && `?${search}`) + window.location.hash;
}

/** A new tab follows the link's own href, so point it at the full target first. */
function pointAtTarget(event: MouseEvent<HTMLAnchorElement>, locale: Locale): string {
  const target = switchTarget(locale);
  event.currentTarget.href = target;
  return target;
}

interface LanguageSwitchProps {
  /** Runs once the choice is saved, right before the page reloads in the other language. */
  onSwitch?: () => void;
  /**
   * Plain text within a line of the page (Figma "LanguageSwitch/inline", the privacy
   * policy's date line) instead of the white pill. The 44px tap targets overhang the line
   * without making it taller, and the outer names line up with the text around it.
   */
  inline?: boolean;
  className?: string;
}

/**
 * 日本語 ・ English: the current language is marked, the other links to the same page in
 * that language. A tap saves the choice (POST /api/locale sets the norosi_locale cookie)
 * and reloads the page there. If saving fails, the page stays and a toast says so.
 */
export function LanguageSwitch({ onSwitch, inline = false, className }: LanguageSwitchProps) {
  const current = useLocale();
  const pathname = usePathname() ?? '/'; // null outside Next (unit tests)
  const t = useTranslations('Info');
  const { addToast } = useToast();

  const switchTo = async (event: MouseEvent<HTMLAnchorElement>, locale: Locale) => {
    const target = pointAtTarget(event, locale);
    // Modified clicks (e.g. Ctrl/Cmd+Enter) open that link in a new tab.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    // Captured now: React clears currentTarget once the handler awaits.
    const link = event.currentTarget;
    const from = window.location.href;
    let saved = false;
    try {
      const res = await fetch('/api/locale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale }),
      });
      saved = res.ok;
    } catch {
      // Offline or blocked: reported below.
    }
    if (!saved) {
      addToast({ type: 'error', message: t('languageSwitchFailed') });
      return;
    }
    // The choice is saved. If the visitor closed the dialog (it may still be animating out,
    // marked data-state="closed") or moved on meanwhile, don't pull them back.
    if (
      !link.isConnected ||
      link.closest('[data-state="closed"]') ||
      window.location.href !== from
    ) {
      return;
    }
    onSwitch?.();
    hardReplace(target);
  };

  return (
    <nav
      aria-label={t('aria.language')}
      className={cn(
        'flex w-fit items-center text-sm font-medium',
        inline ? '-mx-2 -my-3' : 'rounded-full bg-white px-1 shadow-[0_0_8px_rgba(0,0,0,0.15)]',
        className,
      )}
    >
      {locales.map((locale, index) => (
        <Fragment key={locale}>
          {index > 0 && (
            <span aria-hidden="true" className="text-stone-400">
              {inline ? '·' : '・'}
            </span>
          )}
          {locale === current ? (
            <span
              lang={locale}
              aria-current="true"
              className={cn(ITEM, inline ? 'px-2' : 'px-3', 'font-bold text-stone-800')}
            >
              {LANGUAGE_NAMES[locale]}
            </span>
          ) : (
            // The rendered href is the path only; mousedown (middle-click, Ctrl/Cmd-click)
            // and click add the query and hash before the browser follows it.
            <a
              href={localize(pathname, locale)}
              hrefLang={locale}
              lang={locale}
              onMouseDown={(event) => pointAtTarget(event, locale)}
              onClick={(event) => switchTo(event, locale)}
              className={cn(
                ITEM,
                inline ? 'px-2 text-stone-600' : 'px-3 text-stone-500',
                'underline underline-offset-2 hover:text-stone-800',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500',
              )}
            >
              {LANGUAGE_NAMES[locale]}
            </a>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
