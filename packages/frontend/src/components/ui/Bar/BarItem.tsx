import React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/cn';
import type { BarItemProps } from './types';

/**
 * Side slot of the bottom Bar (Home / My Collection / Connect wallet): an icon-only
 * target filling its third of the pill. `relative` keeps it above the pill's dashed
 * `before:` outline.
 *
 * The current page is marked by a 48×28 stone capsule behind the 24px icon, which turns
 * white (Figma "Bar-Small" › Indicator). It adds no height, unlike the old dot under the icon.
 *
 * @example
 * ```tsx
 * <BarItem icon={<HomeIcon />} label="Home" onClick={() => {}} />
 *
 * // Next.js Link (asChild): Home / My Collection stay real <a href> (keyboard / middle-click
 * // semantics); the navigation itself is client-side on every route, including /ar.
 * <BarItem icon={<HomeIcon />} label="Home" asChild>
 *   <Link href="/" />
 * </BarItem>
 * ```
 */
export const BarItem = React.memo(
  React.forwardRef<HTMLElement, BarItemProps>((props, ref) => {
    const { icon, isActive = false, label, asChild = false, className } = props;

    const rootClassName = cn(
      'relative flex h-full flex-1 items-center justify-center text-stone-600',
      'cursor-pointer rounded-full focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-stone-600',
      className,
    );

    const content = (
      <span
        className={cn(
          'flex h-7 w-12 items-center justify-center rounded-full',
          isActive && 'bg-stone-600 text-white',
        )}
      >
        {icon}
      </span>
    );

    if (asChild) {
      const child = (props as { children: React.ReactElement }).children;
      return (
        <Slot ref={ref} className={rootClassName} aria-label={label} aria-pressed={isActive}>
          {React.cloneElement(child, {}, content)}
        </Slot>
      );
    }

    return (
      <button
        ref={ref as React.Ref<HTMLButtonElement>}
        type="button"
        className={rootClassName}
        onClick={(props as { onClick?: (e?: React.MouseEvent<HTMLButtonElement>) => void }).onClick}
        aria-label={label}
        aria-pressed={isActive}
      >
        {content}
      </button>
    );
  }),
);

BarItem.displayName = 'BarItem';
