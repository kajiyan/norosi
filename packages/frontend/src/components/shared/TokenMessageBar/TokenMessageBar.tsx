'use client';

import React, { useMemo, useRef, memo } from 'react';
import { useMessageMarquee } from '@/hooks';
import { useOnScreen } from '@/hooks/useOnScreen';
import { cn } from '@/lib/cn';
import { MESSAGE_CONSTANTS } from './constants';
import { getColorFromIndex, parseColorIndex } from './utils';
import './TokenMessageBar.css';

export interface TokenMessageBarProps {
  /** Message text to display */
  msg: string;
  /** Token's colorIndex for background color */
  colorIndex?: string;
  /** Animation speed in seconds per 100px (default: 10) */
  speedSeconds?: number;
  /** Gap between repeated message units in pixels (default: 6) */
  gapPx?: number;
  /** Additional CSS class name */
  className?: string;
  /** Additional inline styles */
  style?: React.CSSProperties;
}

const TokenMessageBarComponent: React.FC<TokenMessageBarProps> = ({
  msg,
  colorIndex,
  speedSeconds = MESSAGE_CONSTANTS.DEFAULT_SPEED_SECONDS,
  gapPx = MESSAGE_CONSTANTS.DEFAULT_GAP_PX,
  className,
  style,
}) => {
  const textRef = useRef<HTMLSpanElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rotatorRef = useRef<HTMLDivElement>(null);
  const visible = useOnScreen(rootRef);

  const { period, ready, repeatCount } = useMessageMarquee(textRef, {
    gap: gapPx,
    viewportRef: rotatorRef,
    text: msg,
  });

  // Calculate animation duration to maintain consistent visual speed
  // Speed prop is "seconds per 100px" - same logic as MapMarquee.tsx
  const BASE_PIXELS = 100;
  const actualDuration = (period / BASE_PIXELS) * speedSeconds;

  // Dynamic background color from token's colorIndex
  const bgColor = getColorFromIndex(parseColorIndex(colorIndex));

  const messageVars = useMemo(
    () =>
      ({
        '--msg-ad': `${actualDuration}s`,
        '--msg-unit': `${period}px`,
        '--msg-gap': `${gapPx}px`,
        '--token-message-bar-bg': bgColor,
      }) as React.CSSProperties,
    [actualDuration, gapPx, period, bgColor],
  );

  const repeatUnits = Math.max(0, repeatCount - 1);

  return (
    <div
      ref={rootRef}
      className={cn('token-message-bar', className)}
      style={{ ...messageVars, ...style }}
    >
      <div ref={rotatorRef} className="token-message-bar__rotator">
        <div
          className={cn(
            'token-message-bar__track',
            ready && 'token-message-bar__track--animated',
            visible && 'token-message-bar__track--visible',
          )}
        >
          <span ref={textRef} className="token-message-bar__unit">
            {msg}
          </span>
          {Array.from({ length: repeatUnits }).map((_, index) => (
            <span key={index} className="token-message-bar__unit">
              {msg}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};

export const TokenMessageBar = memo(TokenMessageBarComponent);
TokenMessageBar.displayName = 'TokenMessageBar';

export default TokenMessageBar;
