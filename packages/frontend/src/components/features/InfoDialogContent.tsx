'use client';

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

interface InfoDialogContentProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * InfoDialogContent — long-form onboarding modal opened from the home view's
 * InfomationIcon button. Mirrors Figma node 221925:5368 (NOROSI / Modal).
 */
export function InfoDialogContent({ isOpen, onClose }: InfoDialogContentProps) {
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
              aria-label="Close"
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
                Overview
              </DialogTitle>
            </div>
            <DialogDescription className="text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 w-full break-words">
              You were there. You connected with someone there. NOROSI records those moments as
              beacons.
            </DialogDescription>
            <p className="text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 w-full break-words">
              What rises here is more than just a post. Your location, your message, and the
              connections you&apos;ve made are recorded together, rooted in place.
            </p>
            <p className="text-xs font-medium leading-4 tracking-[0.005em] text-stone-400 w-full break-words">
              * In Japanese, NOROSI (狼煙) means &ldquo;signal fire.&rdquo;
            </p>
          </section>

          <section className="flex flex-col gap-2 items-start w-full">
            <div className="py-2">
              <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
                Two ways to light a beacon
              </h2>
            </div>
            <h3 className="text-base font-bold leading-6 tracking-[0.005em] text-stone-800 w-full break-words">
              1. A beacon that fades
            </h3>
          </section>
        </div>

        {/* Image: a beacon that fades (Figma 221925:5385) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/beacon-fades-back.png"
          frontSrc="/images/info-dialog/beacon-fades-front.png"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <p className="text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 w-full break-words">
            Anyone can light one right away. Add a message, and a beacon rises on the map at your
            current location. After 24 hours, it quietly fades away, like real smoke.
          </p>
          <h3 className="text-base font-bold leading-6 tracking-[0.005em] text-stone-800 w-full break-words">
            2. A beacon that lasts
          </h3>
        </div>

        {/* Image: a beacon that lasts (Figma 221925:5391) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/beacon-lasts-back.png"
          frontSrc="/images/info-dialog/beacon-lasts-front.png"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <section className="flex flex-col gap-2 items-start w-full">
            <p className="text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 w-full break-words">
              Connect your wallet before lighting one, and your beacon is minted on the blockchain
              as an NFT. Your location, your message, and a color determined by the day&rsquo;s
              weather are recorded permanently, and it never fades.
            </p>
            {/* Weather color palette chart (552:1204 portrait) */}
            <div className="relative w-full aspect-[552/1204]">
              <img
                src="/images/info-dialog/weather-chart.png"
                alt="Weather color palette: 13 weather types each mapped to a signature color used for permanent beacons"
                className="absolute inset-0 w-full h-full object-cover"
                loading="lazy"
              />
            </div>
          </section>
          <div className="py-2 w-full">
            <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800 w-full break-words">
              This NFT grows through connections
            </h2>
          </div>
        </div>

        {/* Image: grows through connections (Figma 221925:5399) — overflows up behind text above */}
        <LayeredImage
          backSrc="/images/info-dialog/grows-back.png"
          frontSrc="/images/info-dialog/grows-front.png"
          className="relative z-[1]"
        />

        <div className="relative z-[2] flex flex-col gap-10 items-start px-8 py-6 w-full">
          <section className="flex flex-col gap-2 items-start w-full">
            <p className="text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 w-full break-words">
              By referencing other beacons, and by being referenced in return, your beacon becomes
              part of a growing web of relationships. The more connections it gathers, the richer
              the waves of smoke depicted in the NFT become. Those connections themselves transform
              the artwork.
            </p>
            {/* Connections diagram (1520:878 landscape) */}
            <div className="relative w-full aspect-[1520/878]">
              <img
                src="/images/info-dialog/connections.png"
                alt="Diagram of how beacon-to-beacon references form a growing network"
                className="absolute inset-0 w-full h-full object-cover"
                loading="lazy"
              />
            </div>
          </section>
          <div className="flex items-start py-2 w-full">
            <p className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800 text-center w-full">
              Light your beacon.
            </p>
          </div>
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
      // rootMargin -25% on the bottom shrinks the trigger zone to the upper
      // 75% of the modal viewport. This delays the fade so it does NOT fire
      // for the first section while the modal is still opening (where the
      // section is only peeking in at the very bottom of the viewport).
      { root: scrollRoot, rootMargin: '0px 0px -25% 0px', threshold: 0 },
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
      {/* Front layer — rises in: starts 8px below its final position and
          fades up over 1400ms with an expo-out curve, so the smoke "lifts"
          into place with a soft, drifting tail. The `translate-y-2` initial
          offset reads as "negative Y" in the Cartesian sense (below the
          origin) — translating CSS-positive moves the element down, then
          animating to `translate-y-0` carries it upward into rest. */}
      <div
        className={cn(
          'absolute bottom-0 left-0 w-full transition-[opacity,translate] duration-[1400ms] ease-[cubic-bezier(0.16,1,0.3,1)]',
          frontVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2',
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
