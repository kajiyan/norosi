'use client';

import { useTranslations } from 'next-intl';
import React, { memo } from 'react';
import { TokenActivity, MintEvent, TransferEvent } from '@/hooks/useTokenDetail';
import { PlusIcon, ArrowRightIcon } from '@/components/ui/Icons';
import { formatRelativeTime } from '@/lib/date';
import { formatAddress } from '@/lib/formatAddress';

interface ItemDetailActivityProps {
  activity: TokenActivity;
  loading?: boolean;
  /** Activity query error — surfaced as a distinct error state, not the empty state. */
  error?: Error | null;
}

/**
 * Mint event item component
 */
const MintEventItem: React.FC<{ event: MintEvent }> = ({ event }) => {
  const t = useTranslations('Item.activity');
  const tTime = useTranslations('Common.time');
  return (
    <div className="item-detail-activity__item">
      <div className="item-detail-activity__item-icon">
        <PlusIcon size={16} />
      </div>
      <div className="item-detail-activity__item-content">
        <div className="item-detail-activity__item-type">{t('minted')}</div>
        <div className="item-detail-activity__item-address">
          {t('mintedTo', { address: formatAddress(event.to.address) })}
        </div>
        <div className="item-detail-activity__item-time">
          {formatRelativeTime(event.timestamp, tTime)}
        </div>
      </div>
    </div>
  );
};

/**
 * Transfer event item component
 */
const TransferEventItem: React.FC<{ event: TransferEvent }> = ({ event }) => {
  const t = useTranslations('Item.activity');
  const tTime = useTranslations('Common.time');
  return (
    <div className="item-detail-activity__item">
      <div className="item-detail-activity__item-icon">
        <ArrowRightIcon size={16} />
      </div>
      <div className="item-detail-activity__item-content">
        <div className="item-detail-activity__item-type">{t('transferred')}</div>
        <div className="item-detail-activity__item-address">
          {formatAddress(event.from.address)} → {formatAddress(event.to.address)}
        </div>
        <div className="item-detail-activity__item-time">
          {formatRelativeTime(event.timestamp, tTime)}
        </div>
      </div>
    </div>
  );
};

/**
 * ItemDetailActivity - Transaction history section
 * Shows mint and transfer events from Subgraph
 */
const ItemDetailActivityComponent: React.FC<ItemDetailActivityProps> = ({
  activity,
  loading = false,
  error = null,
}) => {
  const t = useTranslations('Item.activity');
  const { mintEvent, transferEvents } = activity;
  const hasActivity = mintEvent || transferEvents.length > 0;

  if (loading) {
    return (
      <section className="item-detail-activity">
        <h2 className="item-detail-activity__title">{t('title')}</h2>
        <div className="item-detail-activity__empty">{t('loading')}</div>
      </section>
    );
  }

  // A failed activity query must NOT fall through to the "No activity found"
  // empty state — surface a distinct error state instead.
  if (error) {
    return (
      <section className="item-detail-activity">
        <h2 className="item-detail-activity__title">{t('title')}</h2>
        <div className="item-detail-activity__empty">{t('error')}</div>
      </section>
    );
  }

  if (!hasActivity) {
    return (
      <section className="item-detail-activity">
        <h2 className="item-detail-activity__title">{t('title')}</h2>
        <div className="item-detail-activity__empty">{t('empty')}</div>
      </section>
    );
  }

  return (
    <section className="item-detail-activity">
      <h2 className="item-detail-activity__title">{t('title')}</h2>
      <div className="item-detail-activity__list">
        {/* Transfer events (newest first) */}
        {transferEvents.map((event) => (
          <TransferEventItem key={event.id} event={event} />
        ))}
        {/* Mint event (always last/oldest) */}
        {mintEvent && <MintEventItem event={mintEvent} />}
      </div>
    </section>
  );
};

export const ItemDetailActivity = memo(ItemDetailActivityComponent);
ItemDetailActivity.displayName = 'ItemDetailActivity';
