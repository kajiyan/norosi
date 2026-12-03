import { createTranslator } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { formatFullDate, formatFullDateTime, formatRelativeTime } from '../date';

// Local-time fixtures: the helpers format in the browser's time zone, so these hold in any TZ.
const THURSDAY = new Date(2025, 5, 19, 20, 32, 51).getTime() / 1000;
const NOW = new Date(2026, 9, 10, 12, 0, 0).getTime();

const timeT = (locale: 'en' | 'ja') =>
  createTranslator({ locale, messages: clientMessages(locale), namespace: 'Common.time' });

describe('formatFullDate', () => {
  it('keeps the English format byte-identical', () => {
    expect(formatFullDate(String(THURSDAY), 'en')).toBe('Thursday 19 June 2025 20:32:51');
  });

  it('formats Japanese like the vertical clock', () => {
    expect(formatFullDate(THURSDAY, 'ja')).toBe('2025年6月19日 木曜日 20:32:51');
  });

  it('returns an empty string for an invalid timestamp instead of throwing', () => {
    expect(formatFullDate('', 'en')).toBe('');
    expect(formatFullDate(Number.NaN, 'ja')).toBe('');
  });
});

describe('formatFullDateTime', () => {
  // The vertical clock's spec example (a Saturday), local time.
  const SATURDAY = new Date(2026, 9, 10, 23, 9, 52);

  it('formats Japanese as year, month, day, weekday and 24-hour time', () => {
    expect(formatFullDateTime(SATURDAY, 'ja')).toBe('2026年10月10日 土曜日 23:09:52');
  });

  it('keeps the English clock format', () => {
    expect(formatFullDateTime(SATURDAY, 'en')).toBe('Saturday 10 October 2026 23:09:52');
  });

  it('writes the Japanese vertical clock as （土） and 時分秒; English ignores the option', () => {
    expect(formatFullDateTime(SATURDAY, 'ja', { vertical: true })).toBe(
      '2026年10月10日（土）23時09分52秒',
    );
    expect(formatFullDateTime(SATURDAY, 'en', { vertical: true })).toBe(
      'Saturday 10 October 2026 23:09:52',
    );
  });

  it('pads the midnight hour as 00 in both locales', () => {
    const midnight = new Date(2026, 0, 1, 0, 5, 0);
    expect(formatFullDateTime(midnight, 'en')).toBe('Thursday 1 January 2026 00:05:00');
    expect(formatFullDateTime(midnight, 'ja')).toBe('2026年1月1日 木曜日 00:05:00');
  });

  it('returns an empty string for an invalid date instead of throwing', () => {
    expect(formatFullDateTime(new Date(Number.NaN), 'ja')).toBe('');
  });
});

describe('formatRelativeTime', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [30, 'just now', 'たったいま'],
    [60, '1 minute ago', '1分前'],
    [2 * 3600, '2 hours ago', '2時間前'],
    [86400, '1 day ago', '1日前'],
    [45 * 86400, '1 month ago', '1か月前'],
    [800 * 86400, '2 years ago', '2年前'],
  ])('%is ago → "%s" / "%s"', (seconds, en, ja) => {
    const timestamp = NOW / 1000 - seconds;
    expect(formatRelativeTime(timestamp, timeT('en'))).toBe(en);
    expect(formatRelativeTime(String(timestamp), timeT('ja'))).toBe(ja);
  });
});
