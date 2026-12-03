import { useTranslations } from 'next-intl';
import React from 'react';
import { cn } from '@/lib/cn';
import type { WeatherCondition } from '@/lib/weatherTokens';

interface WeatherIconProps {
  weatherId?: WeatherCondition;
  className?: string;
}

/**
 * Weather condition to Norosi icon font Unicode mapping
 * Icons are assigned to Unicode range U+E900 ~ U+E90C (13 icons)
 */
const WEATHER_ICON_MAP: Record<WeatherCondition, string> = {
  0: '\uE900', // Clear Sky (快晴)
  1: '\uE901', // Mainly Clear (おおむね晴れ)
  2: '\uE902', // Partly Cloudy (晴れときどきくもり)
  3: '\uE903', // Overcast (くもり)
  4: '\uE904', // Drizzle (霧雨)
  5: '\uE905', // Slight Rain (小雨)
  6: '\uE906', // Moderate Rain (雨)
  7: '\uE907', // Freezing Rain (雨氷)
  8: '\uE908', // Heavy Rain (強い雨)
  9: '\uE909', // Thunderstorm (雷雨)
  10: '\uE90A', // Heavy Thunderstorm (激しい雷雨)
  11: '\uE90B', // Snow (雪)
  12: '\uE90C', // Fog (霧)
} as const;

/**
 * Weather icon component using Norosi icon font
 *
 * @example
 * ```tsx
 * <WeatherIcon weatherId={0} /> // Clear Sky
 * <WeatherIcon weatherId={6} className="text-blue-500" /> // Moderate Rain with custom color
 * ```
 */
export const WeatherIcon: React.FC<WeatherIconProps> = React.memo(
  ({ weatherId = 0, className }) => {
    const icon = WEATHER_ICON_MAP[weatherId] || WEATHER_ICON_MAP[0];
    const t = useTranslations('Common');
    const label = t(`weather.${weatherId}`);

    return (
      <span
        // leading-none goes last: tailwind-merge drops it for a caller's text-[size] (font size
        // and leading conflict), and the line box then grows to the inherited 1.5em (66px for the
        // info dialog's 44px glyph) — while the -0.075em nudge assumes a 1em box.
        className={cn(
          'font-norosi text-[1.5rem] inline-block -translate-y-[0.075em]',
          className,
          'leading-none',
        )}
        aria-label={label}
        role="img"
      >
        {icon}
      </span>
    );
  },
);

WeatherIcon.displayName = 'WeatherIcon';
