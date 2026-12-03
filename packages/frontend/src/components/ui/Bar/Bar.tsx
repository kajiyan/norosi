'use client';

import { useTranslations } from 'next-intl';
import React from 'react';
import { cn } from '@/lib/cn';
import type { BarProps } from './types';

/**
 * Bottom navigation bar — a floating pill (Figma "Bar-Small", 362×44) with an inner dashed
 * outline 5px inside the 1px border. The Figma frame builds that outline from per-slot
 * spacers + dashed boxes; one `before:` pseudo-element draws the same line here, and the
 * center slot's circle button paints over it.
 *
 * The outer <nav> spans the viewport but ignores pointer events, so taps around the pill
 * reach the map underneath. Pages reserve its footprint via `getLayoutPadding()` /
 * `getBarClearance()` (constants/layout.ts).
 *
 * @example
 * ```tsx
 * <Bar>
 *   <BarItem icon={<HomeIcon />} label="Home" isActive asChild>
 *     <Link href="/" />
 *   </BarItem>
 *   <BarCenterButton onChain={false} label="Light" onClick={openMint} />
 *   <BarItem icon={<UserIcon />} label="Connect wallet" onClick={connect} />
 * </Bar>
 * ```
 */
export const Bar: React.FC<BarProps> = React.memo(({ className, style, children }) => {
  const t = useTranslations('Shell.bar');
  return (
    <nav
      className={cn(
        'pointer-events-none fixed inset-x-0 z-50 flex justify-center',
        'bottom-[calc(var(--bar-safe-bottom)+16px)]',
        'pl-[calc(env(safe-area-inset-left,0px)+20px)] pr-[calc(env(safe-area-inset-right,0px)+20px)]',
        className,
      )}
      style={style}
      aria-label={t('navigation')}
      // Layout code finds the Bar by this attribute, not by its translated label.
      data-main-bar=""
    >
      <div
        className={cn(
          'pointer-events-auto relative flex h-11 w-full max-w-[362px] items-center',
          'rounded-full border border-stone-600 bg-white',
          "before:pointer-events-none before:absolute before:inset-[4px] before:rounded-full before:border before:border-dashed before:border-stone-600 before:content-['']",
        )}
        role="group"
        aria-label={t('tabs')}
      >
        {children}
      </div>
    </nav>
  );
});

Bar.displayName = 'Bar';
