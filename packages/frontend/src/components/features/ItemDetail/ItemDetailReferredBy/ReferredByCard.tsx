'use client';

import { useTranslations } from 'next-intl';
import React, { memo, useMemo } from 'react';
import { Link } from '@/i18n/navigation';
import { Token } from '@/types';
import { Genkouyoushi } from '../../Genkouyoushi';
import { IconButton } from '@/components/ui/IconButton';
import { BranchIcon, EyesIcon, TelescopeIcon, QuoteIcon, NorosiLogo } from '@/components/ui/Icons';
import { WeatherIcon } from '@/components/ui/WeatherIcon';
import { isValidWeatherColorIndex } from '@/config/gpsConfig';
import { formatTokenId } from '@/lib/formatTokenId';
import { formatDistanceFromMeters } from '@/lib/formatDistance';
import { formatMintTimestamp } from '@/lib/date';
import type { FooterMetricItem } from '../../Genkouyoushi/types';

interface ReferredByCardProps {
  token: Token;
  chain: string;
  address: string;
}

/**
 * ReferredByCard - Individual token card in ReferredBy chain
 * Based on Figma design node-id=220883-12743
 *
 * Structure (updated to match Figma):
 * - Header: "NOROSI" + Weather Icon (Norosi font) + Token ID (#001 format) - Inter Bold 20px, stone-600
 * - Paper: Genkouyoushi (displayOnly, medium size with metrics footer)
 * - Footer: Date (Inter Bold 16px) + IconButtons (absolute positioned)
 */
const ReferredByCardComponent: React.FC<ReferredByCardProps> = ({ token, chain, address }) => {
  const t = useTranslations('Item.referredBy.aria');
  const displayTreeIndex = `#${formatTokenId(token.treeIndex)}`;
  // 0–12 is a weather; 13 means "no weather recorded" (and an unreadable value says nothing
  // either): no icon then, as on the item and collection screens — not the fog of 12.
  const colorIndex = parseInt(token.colorIndex, 10);
  const displayRefCount = token.refCount || '0';
  const displayDistance = formatDistanceFromMeters(token.totalDistance);
  const displayDate = formatMintTimestamp(token.createdAt);

  const historyUrl = `/history/${chain}/${address}/${token.treeId}#${token.treeIndex}`;
  const detailUrl = `/item/${chain}/${address}/${token.tokenId}`;

  // Metrics for Genkouyoushi footer (inside the paper component)
  const metrics: FooterMetricItem[] = useMemo(
    () => [
      { icon: <TelescopeIcon size={14} />, label: displayDistance },
      { icon: <QuoteIcon size={14} />, label: displayRefCount },
    ],
    [displayDistance, displayRefCount],
  );

  return (
    <article className="referred-by-card">
      {/* Inner wrapper to align header/footer with Genkouyoushi width */}
      <div className="referred-by-card__inner">
        {/* Header: NOROSI Logo + Weather Icon + Token ID */}
        <header className="referred-by-card__header">
          <span className="referred-by-card__brand">
            <NorosiLogo height={20} className="referred-by-card__logo" />
            {isValidWeatherColorIndex(colorIndex) && (
              <WeatherIcon weatherId={colorIndex} className="referred-by-card__weather-icon" />
            )}
          </span>
          <span className="referred-by-card__token-id">{displayTreeIndex}</span>
        </header>

        {/* Paper (Genkouyoushi) with metrics inside footer */}
        <div className="referred-by-card__paper">
          {/* a11y (#313): the displayOnly Genkouyoushi grid is aria-hidden, so expose the
              raw message as sr-only text. BEFORE the component so the AT reading order
              (message → metrics) matches the visual order — the Genkouyoushi metrics
              footer is NOT aria-hidden (WCAG 1.3.2). Unlike ItemDetailPaper, this card
              has no other accessible copy of token.message (no TokenMessageBar). */}
          {token.message && <span className="sr-only">{token.message}</span>}
          <Genkouyoushi
            displayOnly={true}
            value={token.message || ''}
            size="medium"
            metrics={metrics}
          />
        </div>

        {/* Footer: Date + Action buttons - no gap from paper */}
        <footer className="referred-by-card__footer">
          <span className="referred-by-card__date">{displayDate}</span>
          <div className="referred-by-card__actions">
            <IconButton
              asChild
              icon={<BranchIcon />}
              variant="default"
              size="md"
              aria-label={t('history')}
            >
              <Link href={historyUrl} />
            </IconButton>
            <IconButton
              asChild
              icon={<EyesIcon />}
              variant="default"
              size="md"
              aria-label={t('details')}
            >
              <Link href={detailUrl} />
            </IconButton>
          </div>
        </footer>
      </div>
    </article>
  );
};

export const ReferredByCard = memo(ReferredByCardComponent);
ReferredByCard.displayName = 'ReferredByCard';

export default ReferredByCard;
