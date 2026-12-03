'use client';

import React, { memo } from 'react';
import { Genkouyoushi } from '@/components/features/Genkouyoushi';

interface ItemDetailPaperProps {
  message: string;
}

/**
 * ItemDetailPaper - Paper section from Figma design (node-id=220894-6496)
 * Displays Genkouyoushi with token message (displayOnly mode)
 */
const ItemDetailPaperComponent: React.FC<ItemDetailPaperProps> = ({ message }) => {
  return (
    <div className="item-detail-paper">
      <div className="item-detail-paper__container">
        {/* a11y (#313): intentionally NO sr-only message alternative here (unlike
            ReferredByCard). On ItemDetailPage the same token.message is already exposed
            to AT by ItemDetailMap → TokenMessageBar, so adding one would double-announce. */}
        <Genkouyoushi displayOnly={true} value={message} size="medium" />
      </div>
    </div>
  );
};

export const ItemDetailPaper = memo(ItemDetailPaperComponent);
ItemDetailPaper.displayName = 'ItemDetailPaper';
