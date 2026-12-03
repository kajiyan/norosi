import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { InfoDialogContent } from '../InfoDialogContent';

describe('InfoDialogContent (Japanese)', () => {
  it('names the dialog, its close button and the 13-card weather chart in Japanese', () => {
    render(
      <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
        <InfoDialogContent isOpen onClose={() => {}} />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole('dialog', { name: 'あらまし' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '閉じる' })).toBeInTheDocument();

    // Weather names come from Common.weather in id order; the glyphs are hidden because
    // the visible label already names each card.
    const chart = screen.getByRole('list', { name: /^天気の色：/ });
    const cards = within(chart).getAllByRole('listitem');
    expect(cards).toHaveLength(13);
    expect(cards[0]).toHaveTextContent('快晴');
    expect(cards[12]).toHaveTextContent('霧');
    expect(within(chart).queryAllByRole('img')).toHaveLength(0);

    // The name note glosses NOROSI for English readers; Japanese leaves it out entirely.
    expect(screen.getByRole('dialog').querySelectorAll('p:empty')).toHaveLength(0);

    // The connections image compares two NFTs' smoke, so its alt says so.
    expect(screen.getByRole('img', { name: /^つながりの数による煙の違い：/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^NFT同士のつながり：/ })).toBeInTheDocument();

    // The language switch marks Japanese; the policy link stays in Japanese.
    const nav = screen.getByRole('navigation', { name: '言語' });
    expect(within(nav).getByText('日本語')).toHaveAttribute('aria-current', 'true');
    expect(within(nav).getByRole('link', { name: 'English' })).toHaveAttribute('lang', 'en');
    expect(screen.getByRole('link', { name: 'プライバシーポリシー' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });
});

describe('InfoDialogContent (English)', () => {
  it('keeps the name note for English readers', () => {
    render(<InfoDialogContent isOpen onClose={() => {}} />);

    expect(
      screen.getByText('* In Japanese, NOROSI (狼煙) means “signal fire.”'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: /^How connections change the smoke:/ }),
    ).toBeInTheDocument();
  });
});
