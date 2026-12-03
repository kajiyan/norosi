'use client';

import React, { useMemo, useRef } from 'react';
import { MESSAGE_CONSTANTS } from './constants';
import { useMessageMarquee } from '@/hooks';
import { useOnScreen } from '@/hooks/useOnScreen';
import { QuoteIcon, TelescopeIcon } from '@/components/ui/Icons';
import { Link } from '@/i18n/navigation';
import { buildItemUrl } from '@/lib/chain/tokenUrls';
import { cn } from '@/lib/cn';
import { formatDistanceFromMeters } from '@/lib/formatDistance';
import { formatTokenId } from '@/lib/formatTokenId';
import { prepareMarqueeMessage } from '@/lib/marquee';
import './History.css';

export interface MessageProps {
  msg: string;
  speedSeconds?: number;
  gapPx?: number;
  backgroundColor?: string;
  textColor?: string;
}

const MessageComponent: React.FC<MessageProps> = ({
  msg,
  speedSeconds = MESSAGE_CONSTANTS.DEFAULT_SPEED_SECONDS,
  gapPx = MESSAGE_CONSTANTS.DEFAULT_GAP_PX,
  backgroundColor,
  textColor = MESSAGE_CONSTANTS.DEFAULT_TEXT_COLOR,
}) => {
  const textRef = useRef<HTMLSpanElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rotatorRef = useRef<HTMLDivElement>(null);
  const visible = useOnScreen(rootRef);

  const { period, ready, repeatCount } = useMessageMarquee(textRef, {
    gap: gapPx,
    viewportRef: rotatorRef,
    text: msg,
  });

  const messageVars = useMemo(
    () =>
      ({
        '--msg-ad': `${speedSeconds}s`,
        '--msg-unit': `${period}px`,
        '--msg-gap': `${gapPx}px`,
      }) satisfies Record<'--msg-ad' | '--msg-unit' | '--msg-gap', string>,
    [gapPx, period, speedSeconds],
  );

  const repeatUnits = useMemo(() => Math.max(0, repeatCount - 1), [repeatCount]);

  return (
    <div
      ref={rootRef}
      className={cn('history-message-bar', !backgroundColor && 'history-message-bar--default')}
      style={{
        ...messageVars,
        ...(backgroundColor ? { backgroundColor } : {}),
        color: textColor,
      }}
    >
      <div ref={rotatorRef} className="history-message-rotator">
        <div
          className={cn(
            'history-marquee-track',
            ready && 'history-marquee-track--animated',
            visible && 'history-marquee-track--visible',
          )}
        >
          <span ref={textRef} className="history-marquee-unit">
            {msg}
          </span>
          {Array.from({ length: repeatUnits }).map((_, index) => (
            <span key={index} className="history-marquee-unit">
              {msg}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};

const Message = React.memo(MessageComponent);
Message.displayName = 'HistoryItemMessage';

export interface HistoryItemProps {
  tokenId: number;
  /** Blockchain tokenId for URL navigation */
  blockchainTokenId: string;
  referenceCount?: number;
  distanceMeters?: string;
  msg: string;
  msgSpeedSeconds?: number;
  msgGapPx?: number;
  msgBgColor?: string;
  msgTextColor?: string;
  className?: string;
  style?: React.CSSProperties;
}

const HistoryItemComponent: React.FC<HistoryItemProps> = ({
  tokenId,
  blockchainTokenId,
  referenceCount = 0,
  distanceMeters = '0',
  msg,
  msgSpeedSeconds = MESSAGE_CONSTANTS.DEFAULT_SPEED_SECONDS,
  msgGapPx = MESSAGE_CONSTANTS.DEFAULT_GAP_PX,
  msgBgColor,
  msgTextColor,
  className,
  style,
}) => {
  const displayTokenId = useMemo(() => `#${formatTokenId(tokenId)}`, [tokenId]);
  const displayDistance = useMemo(() => formatDistanceFromMeters(distanceMeters), [distanceMeters]);
  const marqueeMsg = useMemo(() => prepareMarqueeMessage(msg), [msg]);

  // Generate navigation URL (OpenSea compliant format) from the configured deployment.
  const itemUrl = buildItemUrl(blockchainTokenId);

  return (
    <Link href={itemUrl} className="history-item-link">
      <div className={cn('history-item', className)} style={style} data-token-id={tokenId}>
        {/* Before section - 上部のタグ（参照数） */}
        <div className="history-center-wrapper">
          <div className="history-tag">
            <QuoteIcon size={12} className="history-tag__icon" />
            <span className="history-tag__text">{referenceCount}</span>
          </div>
        </div>

        {/* Contents section - 煙とトークンID */}
        <div className="history-message-container">
          {/* 煙の表示エリア */}
          <Message
            msg={marqueeMsg}
            speedSeconds={msgSpeedSeconds}
            gapPx={msgGapPx}
            backgroundColor={msgBgColor}
            textColor={msgTextColor}
          />

          {/* Token ID */}
          <div className="history-token-id">{displayTokenId}</div>
        </div>

        {/* After section - 下部のタグ（距離） */}
        <div className="history-center-wrapper">
          <div className="history-tag">
            <TelescopeIcon size={12} className="history-tag__icon" />
            <span className="history-tag__text">{displayDistance}</span>
          </div>
        </div>
      </div>
    </Link>
  );
};

export const HistoryItem = React.memo(HistoryItemComponent);
HistoryItem.displayName = 'HistoryItem';

export default HistoryItem;
