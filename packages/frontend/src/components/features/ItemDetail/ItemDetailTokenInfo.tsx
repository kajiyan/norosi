'use client';

import React, { memo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { CopyIcon, PlusIcon } from '@/components/ui/Icons';
import { useToast } from '@/components/ui/Toast';
import { useMetaMaskNftImport } from '@/hooks/useMetaMaskNftImport';
import { formatAddress } from '@/lib/formatAddress';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

interface ItemDetailTokenInfoProps {
  /**
   * The ACTIVE deployment's canonical identity for this NFT, resolved by
   * `resolveActiveItemNftReference` — never raw route params. This is the
   * security boundary that keeps the copy rows / MetaMask import from ever
   * presenting a spoofed contract address.
   */
  reference: ActiveNftReference;
}

/**
 * ItemDetailTokenInfo - MetaMask import affordances.
 *
 * - "Add to MetaMask" one-click button, shown ONLY when a desktop MetaMask
 *   extension is detected (wallet_watchAsset ERC721 is extension-only).
 *   Lives here rather than in ItemDetailLinks so the links `<nav>` keeps
 *   containing only navigation, not command buttons.
 * - Contract Address / Token ID rows with copy buttons — the manual-import
 *   path for MetaMask mobile's "Import NFT" form (its only NFT path), shown
 *   on every platform and requiring no wallet connection.
 */
const ItemDetailTokenInfoComponent: React.FC<ItemDetailTokenInfoProps> = ({ reference }) => {
  const { addToast } = useToast();
  const { isAvailable, isAdding, addNft } = useMetaMaskNftImport(reference);
  // Flips on copy failure: the truncated display would make the "select the
  // text manually" fallback impossible for the address.
  const [showFullAddress, setShowFullAddress] = useState(false);

  const copyValue = async (value: string, label: string, onFailure?: () => void) => {
    // Called directly from the click handler — Clipboard API requires a
    // user-activation context (and a secure context, which we always serve).
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard-unavailable');
      await navigator.clipboard.writeText(value);
      addToast({ type: 'success', message: `${label} copied.` });
    } catch {
      onFailure?.();
      addToast({ type: 'error', message: 'Could not copy. Select the text and copy it manually.' });
    }
  };

  return (
    <section className="item-detail-token-info" aria-label="Token contract details">
      {isAvailable && (
        <Button
          variant="default"
          size="md"
          fullWidth
          leftIcon={<PlusIcon />}
          isLoading={isAdding}
          onClick={addNft}
        >
          Add to MetaMask
        </Button>
      )}

      <dl className="item-detail-token-info__list">
        <div className="item-detail-token-info__row">
          <dt className="item-detail-token-info__label">Contract Address</dt>
          <dd className="item-detail-token-info__value">
            {showFullAddress ? (
              reference.contractAddress
            ) : (
              <>
                {/* Truncated for layout; the full value stays available to
                    assistive tech via the visually-hidden span. */}
                <span aria-hidden="true" title={reference.contractAddress}>
                  {formatAddress(reference.contractAddress)}
                </span>
                <span className="sr-only">{reference.contractAddress}</span>
              </>
            )}
          </dd>
          <button
            type="button"
            className="item-detail-token-info__copy"
            aria-label="Copy contract address"
            onClick={() =>
              copyValue(reference.contractAddress, 'Contract address', () =>
                setShowFullAddress(true),
              )
            }
          >
            <CopyIcon size={20} />
          </button>
        </div>

        <div className="item-detail-token-info__row">
          <dt className="item-detail-token-info__label">Token ID</dt>
          {/* Full 21-digit id (wraps via break-all): users visually verify it
              against MetaMask's import form, so never truncate it. */}
          <dd className="item-detail-token-info__value">{reference.tokenId}</dd>
          <button
            type="button"
            className="item-detail-token-info__copy"
            aria-label="Copy token ID"
            onClick={() => copyValue(reference.tokenId, 'Token ID')}
          >
            <CopyIcon size={20} />
          </button>
        </div>
      </dl>
    </section>
  );
};

export const ItemDetailTokenInfo = memo(ItemDetailTokenInfoComponent);
ItemDetailTokenInfo.displayName = 'ItemDetailTokenInfo';
