import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import type { Locale } from '@/i18n/config';
import { formatFullDateTime } from '@/lib/date';
import { DateTimeStrip } from '../DateTimeStrip';

jest.mock('@/hooks/useWeather', () => ({
  useWeatherData: () => ({ colorIndex: null, hasWeatherData: false }),
}));

// Local time, so the clock reads the same in any time zone.
const NOW = new Date(2026, 9, 10, 23, 9, 52);

/** Renders the strip; returns the reserved (longest) string and the live clock element. */
function renderStrip(locale: Locale) {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
      <DateTimeStrip />
    </NextIntlClientProvider>,
  );
  const reserve = container.querySelector('[aria-hidden="true"]');
  return { reserve: reserve?.textContent, clock: reserve?.nextElementSibling as HTMLElement };
}

describe('DateTimeStrip', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it.each([
    ['ja', '2026年10月10日（土）23時09分52秒', '0000年00月00日（水）00時00分00秒'],
    ['en', 'Saturday 10 October 2026 23:09:52', 'Wednesday 30 September 0000 00:00:00'],
  ] as const)('shows the %s clock and reserves its longest string', (locale, text, longest) => {
    const { reserve, clock } = renderStrip(locale);
    expect(reserve).toBe(longest);
    expect(clock).toHaveTextContent(text);
  });

  // Vertical composition (縦書きの数字): 2–3 digits side by side in one cell (縦中横); one digit
  // and the 4-digit year upright.
  it('composes the Japanese digits for vertical text', () => {
    jest.setSystemTime(new Date(2027, 0, 5, 9, 5, 7));
    const { clock } = renderStrip('ja');
    const style = (digits: string) =>
      Array.from(clock.querySelectorAll('span'))
        .filter((span) => span.textContent === digits)
        .map((span) => span.className);
    expect(clock).toHaveTextContent('2027年1月5日（火）09時05分07秒');
    expect(style('2027')).toEqual(['[text-orientation:upright]']);
    expect(style('1')).toEqual(['[text-orientation:upright]']);
    expect(style('5')).toEqual(['[text-orientation:upright]']);
    expect(style('09')).toEqual(['[text-combine-upright:all]']);
    expect(style('05')).toEqual(['[text-combine-upright:all]']);
    expect(style('07')).toEqual(['[text-combine-upright:all]']);
  });

  it('keeps the English clock one sideways run', () => {
    const { clock } = renderStrip('en');
    expect(clock.querySelector('span')).toBeNull();
  });

  // The reserve must have the shape of the longest output: 2-digit month and day, the widest
  // English weekday and month (Wednesday, September).
  it.each([
    ['ja', new Date(2025, 11, 24, 12, 0, 0)],
    ['en', new Date(2025, 8, 24, 12, 0, 0)],
  ] as const)('reserves the shape of the longest %s output', (locale, longest) => {
    const zeroDigits = (text: string | null | undefined) => text?.replace(/\d/g, '0');
    expect(zeroDigits(renderStrip(locale).reserve)).toBe(
      zeroDigits(formatFullDateTime(longest, locale, { vertical: true })),
    );
  });
});
