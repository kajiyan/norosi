import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { ItemDetailActivity } from '../ItemDetailActivity';
import type { TokenActivity, MintEvent, TransferEvent } from '@/hooks/useTokenDetail';

const emptyActivity: TokenActivity = { mintEvent: null, transferEvents: [] };

const mintEvent: MintEvent = {
  id: 'mint-1',
  tokenId: '351902370136904686',
  to: { id: 'user-1', address: '0x1111111111111111111111111111111111111111' },
  from: '0x0000000000000000000000000000000000000000',
  treeId: 'tree-1',
  generation: '0',
  h3r6: 'a',
  h3r8: 'b',
  h3r10: 'c',
  h3r12: 'd',
  timestamp: '1780718307',
  blockNumber: '39616622',
  transactionHash: '0xabc',
};

const transferEvent: TransferEvent = {
  id: 'xfer-1',
  tokenId: '351902370136904686',
  from: { id: 'user-1', address: '0x1111111111111111111111111111111111111111' },
  to: { id: 'user-2', address: '0x2222222222222222222222222222222222222222' },
  timestamp: '1780718400',
  blockNumber: '39616700',
  transactionHash: '0xdef',
};

describe('ItemDetailActivity', () => {
  it('shows a loading state while activity is loading', () => {
    render(<ItemDetailActivity activity={emptyActivity} loading />);
    expect(screen.getByText('Loading activity...')).toBeInTheDocument();
  });

  it('shows an error state (NOT the empty state) when the activity query errored', () => {
    render(<ItemDetailActivity activity={emptyActivity} error={new Error('boom')} />);
    expect(screen.getByText('Failed to load activity')).toBeInTheDocument();
    // Regression: a GraphQL error must not be silently mis-rendered as "No activity found".
    expect(screen.queryByText('No activity found')).not.toBeInTheDocument();
  });

  it('shows the empty state only when there is genuinely no activity (no error)', () => {
    render(<ItemDetailActivity activity={emptyActivity} />);
    expect(screen.getByText('No activity found')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load activity')).not.toBeInTheDocument();
  });

  it('renders mint and transfer events when present', () => {
    render(<ItemDetailActivity activity={{ mintEvent, transferEvents: [transferEvent] }} />);
    expect(screen.getByText('Minted')).toBeInTheDocument();
    expect(screen.getByText('Transferred')).toBeInTheDocument();
  });

  it('renders in Japanese under the ja catalog', () => {
    render(
      <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
        <ItemDetailActivity activity={{ mintEvent, transferEvents: [transferEvent] }} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'アクティビティ' })).toBeInTheDocument();
    expect(screen.getByText('ミント')).toBeInTheDocument();
    expect(screen.getByText('0x1111...1111へ')).toBeInTheDocument();
    expect(screen.getByText('転送')).toBeInTheDocument();
    expect(screen.getAllByText(/^\d+(分|時間|日|か月|年)前$|^たったいま$/)).toHaveLength(2);
  });
});
