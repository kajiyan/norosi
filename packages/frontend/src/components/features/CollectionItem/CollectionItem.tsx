'use client';

import { useTranslations } from 'next-intl';
import React, { useMemo, memo } from 'react';
import { Token } from '@/types';
import { StaticMap } from '../map';
import { Fusen } from '../Fusen';
import { IconButton } from '@/components/ui/IconButton';
import { BranchIcon, EyesIcon, TelescopeIcon, QuoteIcon } from '@/components/ui/Icons';
import { MintInfoBadge } from './MintInfoBadge';
import { TokenMessageBar } from '@/components/shared/TokenMessageBar';
import { Link } from '@/i18n/navigation';
import { buildItemUrl, buildHistoryUrl } from '@/lib/chain/tokenUrls';
import { MESSAGE_CONSTANTS, STATIC_MAP_CONFIG } from './constants';
import { parseColorIndex } from './utils';
import { CollectionItemBackground } from './CollectionItemBackground';
import { cn } from '@/lib/cn';
import { formatDistanceFromMeters } from '@/lib/formatDistance';
import { formatTokenId } from '@/lib/formatTokenId';
import { prepareMarqueeMessage } from '@/lib/marquee';
import { buildCoordinateUrl } from '@/lib/coordinateUrl';
import './CollectionItem.css';

// Main CollectionItem component props
export interface CollectionItemProps {
  token: Token;
  className?: string;
  style?: React.CSSProperties;
}

const CollectionItemComponent: React.FC<CollectionItemProps> = ({ token, className, style }) => {
  const t = useTranslations('Collection.card.aria');
  // The map note's messages (NFTDetailPanel); the index keeps this page's zero padding
  const tNote = useTranslations('Map.detail');
  // Convert coordinates from millionths of degree to degrees
  // Order: [longitude, latitude] - Mapbox/MapLibre convention
  const center = useMemo<[number, number]>(
    () => [parseFloat(token.longitude) / 1_000_000, parseFloat(token.latitude) / 1_000_000],
    [token.longitude, token.latitude],
  );

  // Format display values - treeIndex is the sequential number within the tree
  const displayTreeIndex = `#${formatTokenId(token.treeIndex)}`;
  const treeIndex = parseInt(token.treeIndex, 10) || 0;
  const displayRefCount = token.refCount || '0';
  const displayDistance = formatDistanceFromMeters(token.totalDistance || '0');

  // Prepare message with full-width space for seamless marquee
  const marqueeMsg = useMemo(() => prepareMarqueeMessage(token.message), [token.message]);

  // Generate navigation URLs (OpenSea compliant format) from the configured deployment.
  const itemUrl = buildItemUrl(token.tokenId);
  const historyUrl = buildHistoryUrl(token.treeId, token.treeIndex);

  // Generate coordinate URL for map navigation (center is [lng, lat])
  const coordinateUrl = useMemo(
    () =>
      buildCoordinateUrl(center[1], center[0], STATIC_MAP_CONFIG.ZOOM, {
        selectTokenId: token.tokenId,
      }),
    [center, token.tokenId],
  );

  return (
    <div
      className={cn('collection-item-wrapper', className)}
      style={style}
      data-token-id={token.tokenId}
    >
      {/* Background layer - SVG wave animation (Fumi.sol compliant) */}
      <CollectionItemBackground token={token} />

      {/* Main card with 2px border - clickable link to map location */}
      <Link href={coordinateUrl} className="collection-item-link">
        <article className="collection-item">
          {/* Inner container with 1px border */}
          <div className="collection-item__inner">
            {/* Map layer */}
            <div className="collection-item__map">
              <StaticMap
                center={center}
                zoom={STATIC_MAP_CONFIG.ZOOM}
                aspectRatio={STATIC_MAP_CONFIG.ASPECT_RATIO}
                width={STATIC_MAP_CONFIG.DEFAULT_WIDTH}
              />
            </div>

            {/* Content layer */}
            <div className="collection-item__content">
              {/* Top tag: reference count */}
              <div className="collection-item__center-wrapper">
                <div className="collection-item__tag">
                  <QuoteIcon size={12} className="collection-item__tag-icon" />
                  <span className="collection-item__tag-text">{displayRefCount}</span>
                </div>
              </div>

              {/* Center: message bar + token ID */}
              <div className="collection-item__message-container">
                <TokenMessageBar
                  msg={marqueeMsg}
                  colorIndex={token.colorIndex}
                  speedSeconds={MESSAGE_CONSTANTS.DEFAULT_SPEED_SECONDS}
                  gapPx={MESSAGE_CONSTANTS.DEFAULT_GAP_PX}
                  className="collection-item__message-bar"
                />
                <div className="collection-item__token-id">{displayTreeIndex}</div>
              </div>

              {/* Bottom tag: total distance */}
              <div className="collection-item__center-wrapper">
                <div className="collection-item__tag">
                  <TelescopeIcon size={12} className="collection-item__tag-icon" />
                  <span className="collection-item__tag-text">{displayDistance}</span>
                </div>
              </div>
            </div>

            {/* Mint info badge: weather icon + timestamp */}
            <MintInfoBadge
              colorIndex={parseColorIndex(token.colorIndex)}
              timestamp={token.createdAt}
            />
          </div>
        </article>
      </Link>

      {/* Footer section with Fusen and navigation buttons */}
      <footer className="collection-item__footer">
        {/* As on the map: the link carries the whole name and the note is decorative, so a
            screen reader hears the message once and no live region sits inside the link.
            Icons are the map's, scaled from its 12px footer to this 10px one. */}
        <Link
          href={itemUrl}
          className="collection-item__fusen-link"
          aria-label={tNote('aria.open', {
            text: token.message || '',
            treeId: token.treeId,
            index: treeIndex,
          })}
        >
          <Fusen
            text={token.message || ''}
            size="small"
            autoScroll
            pageId={
              <span>
                <BranchIcon size={10} className="mr-1 inline-block align-[-0.14em]" />
                {tNote('tree', { treeId: token.treeId, index: formatTokenId(token.treeIndex) })}
              </span>
            }
            footerEnd={<EyesIcon size={12} className="inline-block align-[-0.22em]" />}
            decorative
          />
        </Link>
        <div className="collection-item__actions">
          <IconButton as="a" href={historyUrl} icon={<BranchIcon />} aria-label={t('lineage')} />
        </div>
      </footer>
    </div>
  );
};

export const CollectionItem = memo(CollectionItemComponent);
CollectionItem.displayName = 'CollectionItem';

export default CollectionItem;
