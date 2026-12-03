'use client';

import { useTranslations } from 'next-intl';
import { Genkouyoushi } from './Genkouyoushi';
import type { FooterMetricItem } from './Genkouyoushi/types';
import { Button } from '@/components/ui/Button';
import { NorosiLogo } from '@/components/ui/Icons';
import { useShareToken } from '@/hooks/useShareToken';
import { buildExplorerNftUrl } from '@/lib/chain/tokenUrls';
import { formatTokenId } from '@/lib/formatTokenId';
import { cn } from '@/lib/cn';

interface MintedTokenCardProps {
  /** Position in the tree, shown as `#000`; omitted while unknown. */
  treeIndex?: string;
  message: string;
  metrics?: FooterMetricItem[];
  date: string;
  /** Faded paper for a token that is minted but not indexed yet. */
  dimmed?: boolean;
}

/**
 * "NOROSI #000" + read-only manuscript paper + date — the NFT card of the
 * post-mint result dialog and of the item page's indexing state
 * (Figma 222150:4360 / 222159:4751).
 */
export function MintedTokenCard({
  treeIndex,
  message,
  metrics,
  date,
  dimmed = false,
}: MintedTokenCardProps) {
  return (
    <div className="flex w-[300px] max-w-full flex-col gap-2">
      <div className="flex items-center justify-between text-[20px] leading-none font-bold tracking-[0.005em] text-stone-500">
        <NorosiLogo height={20} />
        {treeIndex !== undefined && <span>{`#${formatTokenId(treeIndex)}`}</span>}
      </div>
      {/* a11y (#313): the displayOnly grid is aria-hidden — expose the message. */}
      {message && <span className="sr-only">{message}</span>}
      <div className={cn(dimmed && 'opacity-40')}>
        <Genkouyoushi displayOnly value={message} size="medium" metrics={metrics} />
      </div>
      <p className="text-base leading-6 font-bold tracking-[0.005em] text-stone-500">{date}</p>
    </div>
  );
}

/** Share + Polygonscan row under the card (result dialog and indexing view). */
export function TokenShareActions({ tokenId }: { tokenId: string }) {
  const t = useTranslations('Common');
  const share = useShareToken();
  return (
    <div className="flex w-full gap-2.5">
      <Button variant="outline" size="md" fullWidth onClick={() => void share(tokenId)}>
        {t('share')}
      </Button>
      <Button
        as="a"
        href={buildExplorerNftUrl(tokenId)}
        target="_blank"
        rel="noopener noreferrer"
        variant="outline"
        size="md"
        fullWidth
      >
        {t('polygonscan')}
      </Button>
    </div>
  );
}
