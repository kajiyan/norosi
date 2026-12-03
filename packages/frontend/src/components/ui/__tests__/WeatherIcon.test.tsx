import React from 'react';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { WeatherIcon } from '../WeatherIcon';

describe('WeatherIcon', () => {
  it("keeps a 1em line box when the caller sizes it with text-[…] (the info dialog's chart)", () => {
    render(
      <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
        <WeatherIcon weatherId={0} className="text-[44px]" />
      </NextIntlClientProvider>,
    );
    const icon = screen.getByRole('img', { name: '快晴' });
    // tailwind-merge drops a leading-* that comes before a font size, so it must come after
    expect(icon).toHaveClass('text-[44px]', 'leading-none');
  });
});
