import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useOnScreen } from '@/hooks/useOnScreen';
import { marqueeRepeatCount } from '@/lib/marquee';
import styles from './openfreemap.module.css';

type Props = {
  text: string;
  /** Seconds to scroll 100px (lower = faster). Maintains consistent speed regardless of text length. Default: 10 */
  speed?: number;
  onActivate?: () => void;
  /** Fixed button width in px (pre-rotation). Prevents feedback loops. Default: 140 */
  width?: number;
  /** Extra gap (px) between repeated copies. Default: 12 */
  gap?: number;
  /** Respect OS-level reduce motion. Default: false */
  respectReducedMotion?: boolean;
  /** Optional number label shown under the marquee, prefixed with '#'. Max 3 digits. */
  badgeNumber?: number;
  /** Optional background color for the marquee (e.g., from TOKEN_COLORS). */
  bgColor?: string;
  /** Night mode — switches badge number text to white. */
  isNight?: boolean;
};

export default function MapMarquee({
  text,
  speed = 10,
  onActivate,
  width = 140,
  gap = 12,
  respectReducedMotion = false,
  badgeNumber,
  bgColor,
  isNight,
}: Props) {
  const t = useTranslations('Map.marker');
  const rootRef = useRef<HTMLButtonElement | null>(null);
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const [unitWidth, setUnitWidth] = useState(0);
  const [ready, setReady] = useState(false);
  // Paused when off screen (the map's markers mount detached and unpositioned)
  const visible = useOnScreen(rootRef);

  // Performance monitoring
  const performanceRef = useRef({
    fontLoadStart: performance.now(),
    measurementStart: 0,
    animationStart: 0,
  });

  const handleActivate = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onActivate?.();
    },
    [onActivate],
  );

  /**
   * Stops pointer/touch event propagation to prevent react-map-gl drag detection interference.
   *
   * Without this, the Map component enters a dragging state when clicking on markers,
   * which causes issues with the click event lifecycle:
   * - react-map-gl uses pointerdown internally for drag detection
   * - If pointerdown propagates to Map, it starts tracking a potential drag
   * - When click fires on the marker (with stopPropagation), the drag never completes
   *
   * @see https://visgl.github.io/react-map-gl/docs/api-reference/marker
   */
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    e.stopPropagation();
  }, []);

  /**
   * Stops touchstart propagation for Chrome DevTools mobile emulation and real touch devices.
   * Touch event sequence: touchstart → touchmove → touchend → click (synthetic)
   */
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    e.stopPropagation();
  }, []);

  const measure = useCallback(() => {
    const spanEl = spanRef.current;
    if (!spanEl) return;

    const el = spanEl as HTMLElement;
    const prev = el.style.width;
    el.style.width = 'auto';

    const rawW = el.scrollWidth || el.getBoundingClientRect().width;
    el.style.width = prev;

    const w = Math.ceil(rawW);

    // Only update if we get a reasonable measurement
    if (w > 0) {
      setUnitWidth((prev) => (prev !== w ? w : prev));
    } else {
      // Retry measurement after a short delay if we get 0 width
      setTimeout(() => {
        if (spanRef.current) {
          const retryW = Math.ceil(
            spanRef.current.scrollWidth || spanRef.current.getBoundingClientRect().width,
          );
          if (retryW > 0) {
            setUnitWidth((prev) => (prev !== retryW ? retryW : prev));
          }
        }
      }, 50);
    }
  }, []);

  useLayoutEffect(() => {
    measure();
    const t = setTimeout(measure, 0);
    return () => clearTimeout(t);
  }, [text, measure]);

  useEffect(() => {
    const spanTarget = spanRef.current;
    if (!spanTarget) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(spanTarget);
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [measure]);

  useEffect(() => {
    const loadFontsAndMeasure = async () => {
      try {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
          measure();
        } else {
          setTimeout(measure, 100);
        }
      } catch (error) {
        console.warn('Font loading detection failed, using fallback:', error);
        setTimeout(measure, 100);
      }
    };

    loadFontsAndMeasure();
  }, [measure, text]);

  useEffect(() => {
    const checkReadyState = () => {
      const hasValidWidth = unitWidth > 0;
      const fontsLoaded = !document.fonts || document.fonts.status === 'loaded';
      const shouldBeReady = hasValidWidth && fontsLoaded;

      setReady(shouldBeReady);
    };

    checkReadyState();

    // Re-check when fonts finish loading
    if (document.fonts) {
      document.fonts.addEventListener('loadingdone', checkReadyState);
      return () => {
        document.fonts.removeEventListener('loadingdone', checkReadyState);
      };
    }
    return undefined;
  }, [unitWidth]);

  useEffect(() => {
    if (ready && visible) {
      performanceRef.current.animationStart = performance.now();
      if (process.env.NODE_ENV === 'development') {
        const totalTime =
          performanceRef.current.animationStart - performanceRef.current.fontLoadStart;
        console.log(`[MapMarquee] Animation started after ${totalTime.toFixed(0)}ms`);
      }
    }
  }, [ready, visible]);

  // Development-only font loading status logging
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return undefined;
    if (!document.fonts) return undefined;

    const logFontStatus = () => {
      console.log('[MapMarquee] Font loading status:', {
        status: document.fonts.status,
        size: document.fonts.size,
      });
    };

    document.fonts.addEventListener('loadingdone', logFontStatus);
    document.fonts.addEventListener('loadingerror', logFontStatus);

    return () => {
      document.fonts.removeEventListener('loadingdone', logFontStatus);
      document.fonts.removeEventListener('loadingerror', logFontStatus);
    };
  }, []);

  const contentBase = Math.max(1, unitWidth);
  const base = contentBase + (gap || 0);
  const period = base;

  // Calculate animation duration to maintain consistent visual speed
  // regardless of text length. Speed prop is "seconds per 100px".
  // This ensures both short and long text scroll at the same px/s rate.
  const BASE_PIXELS = 100;
  const actualDuration = (period / BASE_PIXELS) * speed;

  const style: React.CSSProperties & Record<string, string> = {
    '--ofm-ad': `${actualDuration}s`,
    '--ofm-unit': `${period}px`,
    '--ofm-gap': `${gap}px`,
  };

  const unitText = `${text}\u3000`;

  const badge = useMemo(() => {
    if (badgeNumber === undefined || badgeNumber === null) return null;
    return Math.max(0, Math.min(999, Math.floor(badgeNumber)));
  }, [badgeNumber]);
  const numberText = badge === null ? null : `#${badge}`;

  const repeatCount = useMemo(() => {
    if (!unitWidth) return 0;
    return marqueeRepeatCount(width, period);
  }, [unitWidth, period, width]);

  // Rendered at 1 px per meter; NFTMarkers' scale wrapper turns that into map pixels.
  return (
    <button
      ref={rootRef}
      type="button"
      className={styles['ofm-marquee-wrap']}
      onClick={handleActivate}
      onTouchEnd={handleActivate}
      onTouchStart={handleTouchStart}
      onPointerDown={handlePointerDown}
      aria-label={badge === null ? text : t('aria.label', { text, number: badge })}
    >
      <div
        className={`${styles['ofm-marquee']} ${styles['ofm-marquee--rotated']}`}
        data-ready={ready ? 'true' : 'false'}
        data-visible={visible ? 'true' : 'false'}
        data-respect-rm={respectReducedMotion ? 'true' : 'false'}
        style={{
          ...style,
          width: `${width}px`,
          ...(bgColor ? { backgroundColor: bgColor } : {}),
        }}
      >
        <span
          className={styles['ofm-marquee__track']}
          aria-hidden={!ready}
          style={{ animationPlayState: ready && visible ? 'running' : 'paused' }}
        >
          <span ref={spanRef} className={styles['ofm-marquee__unit']}>
            {unitText}
          </span>
          {Array.from({ length: Math.max(0, repeatCount - 1) }).map((_, i) => (
            <span className={styles['ofm-marquee__unit']} key={i}>
              {unitText}
            </span>
          ))}
        </span>
      </div>
      {numberText === null ? (
        // No number (a temporary signal): a shorter row in its place keeps the bar clear of the
        // dot and, like the number, stays a tap target (the wrap itself takes no pointer events)
        <div className={styles['ofm-marquee__spacer']} />
      ) : (
        <div
          className={styles['ofm-marquee__num']}
          aria-hidden={!ready}
          style={{ color: isNight ? '#fff' : undefined }}
        >
          {numberText}
        </div>
      )}
    </button>
  );
}
