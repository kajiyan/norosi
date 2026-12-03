'use client';

import { useTranslations } from 'next-intl';
import { MintedTokenCard, TokenShareActions } from '../MintedTokenCard';
import { InfomationIcon } from '@/components/ui/Icons';

interface ItemDetailIndexingProps {
  tokenId: string;
  treeIndex?: string;
  /** Polling gave up (see useTokenIndexing) — ask for a reload instead. */
  stalled?: boolean;
}

/**
 * Item page body for a token that is on chain but not in the subgraph yet
 * (Figma 222159:4751). `useTokenIndexing` polls until the real page can render.
 */
export function ItemDetailIndexing({
  tokenId,
  treeIndex,
  stalled = false,
}: ItemDetailIndexingProps) {
  const t = useTranslations('Item.page.indexing');
  return (
    <div className="mx-auto flex w-[300px] max-w-full flex-col items-center gap-5 py-10">
      <MintedTokenCard treeIndex={treeIndex} message="" date="—" dimmed />

      <div className="flex w-full flex-col gap-2.5" role="status">
        <h1 className="text-[20px] leading-none font-bold tracking-[0.005em] text-stone-800">
          {t('title')}
        </h1>
        <p className="text-base leading-6 font-medium tracking-[0.005em] text-gray-500">
          {t('body')}
        </p>
        <p className="flex items-center gap-1.5 text-xs leading-4 text-stone-500">
          <InfomationIcon size={16} aria-hidden="true" />
          {t(stalled ? 'stalled' : 'status')}
        </p>
      </div>

      <TokenShareActions tokenId={tokenId} />
    </div>
  );
}
