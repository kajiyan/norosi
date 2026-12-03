'use client';

import { useLocale, useTranslations } from 'next-intl';
import React from 'react';
import { Link } from '@/i18n/navigation';
import { BranchIcon } from '@/components/ui/Icons/BranchIcon';
import { MAX_TOKEN_INDEX_PER_TREE } from '@/constants';

interface TreeInfoBarProps {
  treeId: string;
  totalTokens: number;
  chain: string;
  address: string;
}

export const TreeInfoBar: React.FC<TreeInfoBarProps> = ({
  treeId,
  totalTokens,
  chain,
  address,
}) => {
  const t = useTranslations('Item.tree');
  const locale = useLocale();
  const index = Math.max(0, totalTokens - 1);
  return (
    <div className="relative z-[2] bg-white px-8 py-3">
      <div
        className="mx-auto flex items-center justify-between"
        style={{ maxWidth: 'var(--item-detail-max-width)' }}
      >
        <Link
          href={`/history/${chain}/${address}/${treeId}`}
          className="flex items-center gap-1 text-gray-600 hover:text-gray-900 transition-colors font-mono text-sm [text-box:trim-both_cap_alphabetic]"
        >
          <BranchIcon size={16} className="text-gray-500" />
          {t('link', { treeId })}
        </Link>
        <span
          className="font-mono text-sm text-gray-500 [text-box:trim-both_cap_alphabetic]"
          aria-label={t('aria.index', { index, max: MAX_TOKEN_INDEX_PER_TREE })}
        >
          {index.toLocaleString(locale)} / {MAX_TOKEN_INDEX_PER_TREE.toLocaleString(locale)}
        </span>
      </div>
    </div>
  );
};
