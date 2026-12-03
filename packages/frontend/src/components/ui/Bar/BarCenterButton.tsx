import React from 'react';
import { cn } from '@/lib/cn';
import { SmokeRiseIcon } from '@/components/ui/Icons';
import type { BarCenterButtonProps } from './types';

/**
 * Center slot of the bottom Bar: the 56px mint button that overhangs the 44px pill by
 * 6px top and bottom (Figma "Bar-Small" › CircleButton).
 *
 * - signal (onChain=false): white disc, 2px dashed stone ring (SVG, 6/3), dashed ring 5px in
 * - NFT (onChain):          stone disc, white ring 1px in, dashed white ring 4px in, white icon
 *
 * The accessible name (Light / Mint / Relay) is the only state signal for assistive
 * tech and e2e (`gps-permission.spec.ts` finds "Light" inside the nav).
 */
export const BarCenterButton = React.memo(({ onChain, label, onClick }: BarCenterButtonProps) => (
  <div className="relative flex flex-1 justify-center">
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-full border-stone-600',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-600',
        onChain ? 'border bg-stone-600 text-white' : 'relative bg-white p-[5px] text-stone-600',
      )}
    >
      {onChain ? (
        <span className="flex size-full items-center justify-center rounded-full border border-white p-[2px]">
          <span className="flex size-full items-center justify-center rounded-full border border-dashed border-white">
            <SmokeRiseIcon size={32} />
          </span>
        </span>
      ) : (
        <>
          {/* CSS border-dashed can't set dash lengths. r=27 keeps the 2px stroke inside the
              56px disc, whose white fill shows through the gaps. 2π·27 = 19 × (5.952 + 2.976),
              so no short dash at the seam; rotated to 12 o'clock and offset half a dash so a
              dash is centred there. Not pathLength="57" + "2 1": Chromium's pathLength scaling
              leaves the seam ~0.6px off (measured; WebKit/Gecko render both identically). */}
          <svg
            viewBox="0 0 56 56"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full"
          >
            <circle
              cx="28"
              cy="28"
              r="27"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="5.952 2.976"
              strokeDashoffset="2.976"
              transform="rotate(-90 28 28)"
            />
          </svg>
          <span className="flex size-full items-center justify-center rounded-full border border-dashed border-stone-600">
            <SmokeRiseIcon size={32} />
          </span>
        </>
      )}
    </button>
  </div>
));

BarCenterButton.displayName = 'BarCenterButton';
