'use client';

import React from 'react';
import { useLocale } from 'next-intl';
import { useCurrentTime } from './hooks';
import { useWeatherData } from '@/hooks/useWeather';
import { WeatherIcon } from '@/components/ui/WeatherIcon';
import type { WeatherCondition } from '@/lib/weatherTokens';
import { cn } from '@/lib/cn';
import { formatFullDateTime } from '@/lib/date';
import type { Locale } from '@/i18n/config';

/**
 * The longest string formatFullDateTime can produce in the datetime font: in English the
 * widest weekday (Wednesday) and month (September); in Japanese 2-digit month and day (every
 * short weekday is one kanji). Digits are tabular, so their values don't matter. Reserving
 * it keeps the strip one fixed length instead of resizing day to day.
 */
const LONGEST_DATETIME: Record<Locale, string> = {
  en: 'Wednesday 30 September 0000 00:00:00',
  ja: '0000年00月00日（水）00時00分00秒',
};

/**
 * Japanese vertical composition: a 2–3-digit number sits side by side in one character cell
 * (縦中横); a 1-digit number and the 4-digit year stand upright, one digit per cell. English
 * keeps its sideways run.
 */
function composeVertical(text: string, locale: Locale): React.ReactNode {
  if (locale !== 'ja') return text;
  return text.split(/(\d+)/).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <span
        key={i}
        className={
          part.length === 2 || part.length === 3
            ? '[text-combine-upright:all]'
            : '[text-orientation:upright]'
        }
        suppressHydrationWarning
      >
        {part}
      </span>
    ),
  );
}

interface DateTimeStripProps {
  className?: string;
}

export const DateTimeStrip: React.FC<DateTimeStripProps> = React.memo(({ className }) => {
  const locale = useLocale();
  const currentTime = useCurrentTime();
  const { colorIndex, hasWeatherData } = useWeatherData();

  return (
    <div
      className={cn(
        'pointer-events-none bg-white py-2 text-stone-600 flex flex-col items-center gap-2',
        className,
      )}
    >
      {hasWeatherData && colorIndex !== null && colorIndex >= 0 && colorIndex <= 12 && (
        <WeatherIcon weatherId={colorIndex as WeatherCondition} />
      )}
      {/* Both spans share one grid cell: the invisible longest string sizes it, the live
          text is centered in it, and nowrap keeps it a single column. */}
      <span className="writing-vertical font-datetime text-xs tracking-[0.005em] grid whitespace-nowrap tabular-nums">
        <span aria-hidden="true" className="invisible [grid-area:1/1]">
          {composeVertical(LONGEST_DATETIME[locale], locale)}
        </span>
        <span className="[grid-area:1/1] text-center" suppressHydrationWarning>
          {composeVertical(formatFullDateTime(currentTime, locale, { vertical: true }), locale)}
        </span>
      </span>
    </div>
  );
});

DateTimeStrip.displayName = 'DateTimeStrip';
