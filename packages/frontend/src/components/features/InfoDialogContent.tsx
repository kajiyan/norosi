'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/Dialog/Dialog';
import { CircleButton } from '@/components/ui/CircleButton';
import { CloseIcon, NorosiLogo } from '@/components/ui/Icons';
import { WeatherIcon } from '@/components/ui/WeatherIcon';
import { LanguageSwitch } from '@/components/features/LanguageSwitch';
import { Link } from '@/i18n/navigation';
import { WEATHER_TOKEN_COLOR_BY_ID, type WeatherCondition } from '@/lib/weatherTokens';

interface InfoDialogContentProps {
  isOpen: boolean;
  onClose: () => void;
  /** Runs once a language switch is saved, right before the page reloads in that language. */
  onLocaleSwitch?: () => void;
}

/** Every weather condition, in id order (0-12). */
const WEATHER_IDS = Object.keys(WEATHER_TOKEN_COLOR_BY_ID).map(Number) as WeatherCondition[];

/**
 * InfoDialogContent — long-form onboarding modal, opened by InfoDialogHost (the ⓘ
 * buttons and the first visit). Mirrors Figma node 221925:5368 (NOROSI / Modal).
 */
export function InfoDialogContent({ isOpen, onClose, onLocaleSwitch }: InfoDialogContentProps) {
  const t = useTranslations('Info');
  const tCommon = useTranslations('Common');
  // Glosses the name for English readers; empty in Japanese, where the name needs no note.
  const nameNote = t('overview.nameNote');
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="p-0 max-h-[calc(100dvh-32px)] overflow-y-auto! overscroll-contain isolate"
      >
        {/* Sticky close button — zero-height sticky wrapper holds an absolute button */}
        <div className="sticky top-0 z-20 h-0">
          <div className="absolute right-2 top-2">
            <CircleButton
              icon={<CloseIcon />}
              variant="white"
              size="sm"
              aria-label={tCommon('close')}
              onClick={onClose}
            />
          </div>
        </div>

        {/* Hero — city night view with the signal-fire bar baked into the asset */}
        <div className="relative w-full aspect-[376/200] overflow-hidden shrink-0">
          <img
            src="/images/info-dialog/hero.jpg"
            alt=""
            width={752}
            height={400}
            className="absolute inset-0 w-full h-full object-cover pointer-events-none"
          />
          {/* Language switch, top-left on the close button's row. It follows Close in the
              DOM, so focus starts on Close and Enter on the auto-opened dialog never
              switches the language. */}
          <LanguageSwitch onSwitch={onLocaleSwitch} className="absolute left-2 top-1.5" />
        </div>

        {/* Logo */}
        <div className="flex justify-center pt-10 pb-2 px-10 shrink-0">
          <NorosiLogo height={32} className="text-stone-800" />
        </div>

        {/* Section: Overview */}
        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <section className="flex flex-col gap-2 items-start w-full">
            <div className="py-2">
              <DialogTitle className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
                {t('overview.title')}
              </DialogTitle>
            </div>
            {/* One sentence per line (the messages' own line breaks). */}
            <DialogDescription className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words whitespace-pre-line">
              {t('overview.lead')}
            </DialogDescription>
            <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words whitespace-pre-line">
              {t('overview.body')}
            </p>
            {nameNote && (
              <p className="text-xs font-medium leading-4 tracking-[0.005em] text-stone-400 w-full break-words">
                {nameNote}
              </p>
            )}
          </section>

          <section className="flex flex-col gap-2 items-start w-full">
            <div className="py-2">
              <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
                {t('ways.title')}
              </h2>
            </div>
            <h3 className="text-base font-bold leading-6 tracking-[0.005em] text-stone-800 w-full break-words">
              {t('ways.fades.title')}
            </h3>
          </section>
        </div>

        {/* Image: a beacon that fades (Figma 221925:5385) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/beacon-fades-back.webp"
          frontSrc="/images/info-dialog/beacon-fades-front.webp"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words">
            {t('ways.fades.body')}
          </p>
          <h3 className="text-base font-bold leading-6 tracking-[0.005em] text-stone-800 w-full break-words">
            {t('ways.lasts.title')}
          </h3>
        </div>

        {/* Image: a beacon that lasts (Figma 221925:5391) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/beacon-lasts-back.webp"
          frontSrc="/images/info-dialog/beacon-lasts-front.webp"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <section className="flex flex-col gap-2 items-start w-full">
            <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words">
              {t('ways.lasts.body')}
            </p>
            {/* Weather color chart: one card per condition (glyph + color token above the
                shared weather name). p-2 leaves room for the card shadows, as the old PNG did.
                role="list" keeps the list semantics Safari drops for list-style: none.
                Labels are 12px and use the card's full width so the longest name
                (晴れときどきくもり) stays on one line down to 320px instead of breaking mid-word.
                In English, "Heavy Thunderstorm" breaks between its two words below 375px; the
                grid keeps the cards in that row the same height. */}
            <ul
              role="list"
              aria-label={t('aria.weatherChart')}
              className="grid w-full grid-cols-2 gap-2 p-2"
            >
              {WEATHER_IDS.map((id) => (
                <li
                  key={id}
                  className="flex flex-col items-center gap-3 rounded-lg bg-white py-3 shadow-[0_0_8px_rgba(0,0,0,0.15)]"
                >
                  {/* The label below names the card, so the glyph's own label is hidden. */}
                  <span aria-hidden="true" className="flex items-center gap-3 text-black">
                    <WeatherIcon weatherId={id} className="text-[44px]" />
                    <span
                      className="size-10 shrink-0"
                      style={{ backgroundColor: WEATHER_TOKEN_COLOR_BY_ID[id] }}
                    />
                  </span>
                  <span className="my-auto text-center text-xs font-medium leading-4 tracking-[0.005em] text-stone-700">
                    {tCommon(`weather.${id}`)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <div className="py-2 w-full">
            <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800 w-full break-words">
              {t('connections.title')}
            </h2>
          </div>
        </div>

        {/* Image: grows through connections (Figma 221925:5399) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/grows-back.webp"
          frontSrc="/images/info-dialog/grows-front.webp"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <section className="flex flex-col gap-2 items-start w-full">
            <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words">
              {t('connections.body')}
            </p>
            {/* Connections diagram (1520:878 landscape). Its "Connections：" captions are
                English pixels; one image serves both locales until a Japanese export exists. */}
            <div className="relative w-full aspect-[1520/878]">
              <img
                src="/images/info-dialog/connections.webp"
                alt={t('aria.connectionsDiagram')}
                className="absolute inset-0 w-full h-full object-cover"
                loading="lazy"
              />
            </div>
          </section>
          <section className="flex flex-col gap-2 items-start w-full">
            {/* One message, one paragraph per line. */}
            {t('connections.lineage')
              .split('\n')
              .map((line) => (
                <p
                  key={line}
                  className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words"
                >
                  {line}
                </p>
              ))}
            {/* Lineage diagram (1200:1222): each child inherits its parent's color, so the
                generations read as one continuous scroll. Its labels are English pixels, like
                the connections diagram above. */}
            <div className="relative w-full aspect-[1200/1222]">
              <img
                src="/images/info-dialog/lineage.webp"
                alt={t('aria.lineageDiagram')}
                className="absolute inset-0 w-full h-full object-cover"
                loading="lazy"
              />
            </div>
          </section>
          <section className="flex flex-col gap-2 items-start w-full">
            <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words">
              {t('beforeClosing.quote')}
            </p>
            <p className="text-sm font-medium leading-5 [&:lang(ja)]:leading-[1.7] tracking-[0.005em] text-stone-600 w-full break-words">
              {t('beforeClosing.body')}
            </p>
          </section>
          <div className="flex items-start py-2 w-full">
            <p className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800 text-center w-full">
              {t('closing')}
            </p>
          </div>
          <Link
            href="/privacy"
            className="self-center inline-flex min-h-11 items-center px-2 text-xs font-medium tracking-[0.005em] text-stone-500 underline underline-offset-2 rounded-sm hover:text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500"
            onClick={(e) => {
              // The dialog lives in the persistent ClientLayout, so a soft navigation would
              // leave it over /privacy: close it first. Modified clicks open a new tab and
              // keep it. (On /ar the hard-exit guard turns this into a full page load.)
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              onClose();
            }}
          >
            {t('privacyLink')}
          </Link>
        </div>

        {/* Bottom inset — matches Figma pb-[16px] */}
        <div aria-hidden="true" className="h-4 w-full shrink-0" />
      </DialogContent>
    </Dialog>
  );
}

interface LayeredImageProps {
  backSrc: string;
  frontSrc: string;
  className?: string;
}

/**
 * Two stacked illustration layers (Figma "-0 1" back / "-1 1" front) that share
 * the same 376:468 art canvas but live inside a shorter 376:280 section frame.
 * Both layers are bottom-anchored, so the 468px artwork extends 188px (≈ 50% of
 * width) above the section, peeking up behind the text section directly above.
 *
 * The "smoke behind text" effect requires the parent (DialogContent) to have
 * `isolate` and each text section to have a higher z-index than this image
 * section — caller passes `relative z-[1]` via className; text sections use
 * `relative z-[2]`.
 */
function LayeredImage({ backSrc, frontSrc, className }: LayeredImageProps) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const [frontVisible, setFrontVisible] = useState(false);

  useEffect(() => {
    const target = sectionRef.current;
    if (!target) return;

    // DialogContent carries role="dialog" (Radix) and owns the modal's internal scroll
    const scrollRoot = target.closest('[role="dialog"]');

    const observer = new IntersectionObserver(
      ([entry]) => {
        // Fire on intersection OR if the section has already scrolled past the
        // viewport top (handles programmatic jumps / anchor links that skip
        // straight over the visible range without firing transition events).
        const rootBounds = entry.rootBounds;
        const alreadyPast = rootBounds != null && entry.boundingClientRect.bottom <= rootBounds.top;
        if (entry.isIntersecting || alreadyPast) {
          setFrontVisible(true);
          observer.disconnect();
        }
      },
      // rootMargin -45% on the bottom shrinks the trigger zone to the upper
      // 55% of the modal viewport, so the fade starts once the section is near
      // the middle — where the reader is looking — instead of at the bottom
      // edge, and never while the modal is still opening.
      { root: scrollRoot, rootMargin: '0px 0px -45% 0px', threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  // Reduced-motion is handled entirely by Tailwind: `motion-reduce:opacity-100`
  // forces the front layer visible and `motion-reduce:transition-none` disables
  // the fade for users with `prefers-reduced-motion: reduce`.

  return (
    <div
      ref={sectionRef}
      className={cn('relative w-full shrink-0 pointer-events-none', className)}
      style={{ aspectRatio: '376/280' }}
    >
      {/* Back layer — always visible from initial render */}
      <div className="absolute bottom-0 left-0 w-full" style={{ aspectRatio: '376/468' }}>
        <img
          src={backSrc}
          alt=""
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover"
        />
      </div>
      {/* Front layer — rises in: starts 32px below its final position and
          fades up over 2000ms with an expo-out curve, so the smoke visibly
          "lifts" into place with a soft, drifting tail. The `translate-y-8` initial
          offset reads as "negative Y" in the Cartesian sense (below the
          origin) — translating CSS-positive moves the element down, then
          animating to `translate-y-0` carries it upward into rest. */}
      <div
        className={cn(
          'absolute bottom-0 left-0 w-full transition-[opacity,translate] duration-[2000ms] ease-[cubic-bezier(0.16,1,0.3,1)]',
          frontVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8',
          'motion-reduce:opacity-100 motion-reduce:translate-y-0 motion-reduce:transition-none',
        )}
        style={{ aspectRatio: '376/468' }}
      >
        <img
          src={frontSrc}
          alt=""
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover"
        />
      </div>
    </div>
  );
}
