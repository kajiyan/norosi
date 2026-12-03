import { useId } from 'react';
import type { IconProps } from './Icon';

/**
 * The Figma "icons/ar" smoke stroke, repeated so it can scroll. One wave period is
 * 8 viewBox units (a left then a right bulge); the path spans y≈41→1 so shifting it
 * up by one period (`animate-smoke-rise`, globals.css @theme) loops seamlessly inside the
 * fixed 4×24 clip window. At rest it matches the Figma frame. Both strokes stay 2px at any
 * rendered size (`non-scaling-stroke`): the Bar draws it at 32px, Figma "Bar-Small" keeps 2px.
 */
const SMOKE_WAVE_D =
  'M19.8944 40.7889C19.3314 39.6627 19.3314 38.3373 19.8944 37.2111L20.1056 36.7889C20.6686 35.6627 20.6686 34.3373 20.1056 33.2111L19.8944 32.7889C19.3314 31.6627 19.3314 30.3373 19.8944 29.2111L20.1056 28.7889C20.6686 27.6627 20.6686 26.3373 20.1056 25.2111L19.8944 24.7889C19.3314 23.6627 19.3314 22.3373 19.8944 21.2111L20.1056 20.7889C20.6686 19.6627 20.6686 18.3373 20.1056 17.2111L19.8944 16.7889C19.3314 15.6627 19.3314 14.3373 19.8944 13.2111L20.1056 12.7889C20.6686 11.6627 20.6686 10.3373 20.1056 9.2111L19.8944 8.7889C19.3314 7.6627 19.3314 6.3373 19.8944 5.2111L20.1056 4.7889C20.6686 3.6627 20.6686 2.3373 20.1056 1.2111L19.8944 0.7889';

/**
 * Smoke rising from a ring — the bottom Bar's center (mint) mark. The wave scrolls
 * upward forever unless the user prefers reduced motion.
 */
export const SmokeRiseIcon = ({ size = 40, className, ...props }: IconProps) => {
  const clipId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M15.3125 26C9.32388 26.5383 5 28.08 5 29.8979C5 32.1634 11.7157 34 20 34C28.2843 34 35 32.1634 35 29.8979C35 28.08 30.6761 26.5383 24.6875 26"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      <g clipPath={`url(#${clipId})`}>
        <path
          d={SMOKE_WAVE_D}
          stroke="currentColor"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          className="motion-safe:animate-smoke-rise"
        />
      </g>
      <defs>
        <clipPath id={clipId}>
          <rect x="18" y="6" width="4" height="24" />
        </clipPath>
      </defs>
    </svg>
  );
};

SmokeRiseIcon.displayName = 'SmokeRiseIcon';
