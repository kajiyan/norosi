'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/cn';
import { Fusen } from '@/components/features/Fusen';
import { IconButton } from '@/components/ui/IconButton';
import { BranchIcon, CloseIcon, EyesIcon } from '@/components/ui/Icons';
import { buildItemUrl } from '@/lib/chain/tokenUrls';
import { SIGNAL_TTL_SECONDS } from '@/types';
import type { ProcessedToken } from '@/types/mapTypes';
import { getBarClearance } from '@/constants/layout';

/** Duration of fade animation in milliseconds */
const FADE_DURATION_MS = 200;

interface NFTDetailPanelProps {
  /** The selected token to display (null triggers fade-out) */
  token: ProcessedToken | null;
  /** Callback when close button is clicked */
  onClose: () => void;
  /** Additional CSS classes */
  className?: string;
  /** Hide navigation links and show expiry time (for ephemeral signals) */
  isSignal?: boolean;
}

/**
 * Stops event propagation to prevent map interactions.
 * Handles both click and pointer events to ensure the panel
 * doesn't trigger map click handlers when interacting with it.
 */
const stopPropagation = (e: React.MouseEvent | React.PointerEvent) => {
  e.stopPropagation();
};

/**
 * NFTDetailPanel Component
 *
 * Displays selected NFT information in a Fusen component with a close button.
 * Positioned at the bottom center of the screen, above the floating bottom Bar.
 *
 * Features:
 * - Fade in/out animation using Tailwind CSS transitions
 * - Cached token during fade-out for smooth transition
 * - Token message display with auto-scrolling
 * - Generation number display in pageId format
 *
 * Accessibility:
 * - ARIA dialog role with descriptive label
 * - Escape key closes the panel
 * - Focus management: close button receives focus on open
 * - Focus restoration: returns focus to previously focused element on close
 * - Event isolation: prevents click propagation to map layer
 *
 * @example
 * <NFTDetailPanel
 *   token={selectedToken}
 *   onClose={() => dispatch(setSelectedToken(null))}
 * />
 */
export function NFTDetailPanel({
  token,
  onClose,
  className,
  isSignal = false,
}: NFTDetailPanelProps) {
  const t = useTranslations('Map.detail');
  const tCommon = useTranslations('Common');
  // Track visibility state for animation
  const [isVisible, setIsVisible] = useState(false);
  // Cache the token during fade-out so content remains while animating
  const cachedTokenRef = useRef<ProcessedToken | null>(null);
  // Track if we should render the component
  const [shouldRender, setShouldRender] = useState(false);
  // Ref for close button to manage focus
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Ref to store previously focused element for focus restoration
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Memoized onClose to avoid unnecessary effect re-runs
  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  // Handle token changes for fade in/out
  useEffect(() => {
    if (token) {
      // Store currently focused element before panel opens
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      // New token: cache it and start fade-in
      cachedTokenRef.current = token;
      setShouldRender(true);
      // Small delay to ensure DOM is ready before starting animation
      requestAnimationFrame(() => {
        setIsVisible(true);
      });
      return; // No cleanup needed for fade-in
    }

    // No token: start fade-out
    setIsVisible(false);
    // Wait for animation to complete before unmounting
    const timer = setTimeout(() => {
      setShouldRender(false);
      cachedTokenRef.current = null;
      // Restore focus to previously focused element
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
        previousFocusRef.current = null;
      }
    }, FADE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [token]);

  // Focus close button when panel becomes visible
  useEffect(() => {
    if (isVisible && closeButtonRef.current) {
      // Delay focus to ensure animation has started
      requestAnimationFrame(() => {
        closeButtonRef.current?.focus();
      });
    }
  }, [isVisible]);

  // Handle Escape key to close panel
  useEffect(() => {
    if (!isVisible) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isVisible, handleClose]);

  // Use current token or cached token (during fade-out)
  const displayToken = token ?? cachedTokenRef.current;

  // Don't render if we shouldn't and have no token to display
  if (!shouldRender || !displayToken) {
    return null;
  }

  // Format pageId: remaining time for signals, tree info for NFTs
  let pageId: React.ReactNode;
  if (isSignal) {
    const expiresAt = displayToken.createdAtTimestamp + SIGNAL_TTL_SECONDS;
    const now = Math.floor(Date.now() / 1000);
    const remaining = expiresAt - now;
    if (remaining <= 0) {
      pageId = t('expired');
    } else {
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      pageId =
        hours > 0 ? t('remainingHours', { hours, minutes }) : t('remainingMinutes', { minutes });
    }
  } else {
    // The tree icon (as on the item page) stands in for the word; the note's link names it.
    // Icons sit on the text's baseline, shifted so their centre meets the digits' centre
    // (about 0.36em up): centring them in the 16px line box left them a little high.
    pageId = (
      <span>
        <BranchIcon size={12} className="mr-1 inline-block align-[-0.14em]" />
        {t('tree', { treeId: displayToken.treeId, index: displayToken.numericTreeIndex })}
      </span>
    );
  }

  // Generate the item URL (OpenSea compliant format) from the configured deployment.
  const itemUrl = buildItemUrl(displayToken.tokenId);

  return (
    <div
      role="dialog"
      aria-label={isSignal ? t('aria.signal') : t('aria.nft')}
      aria-modal="false"
      className={cn(
        // Positioning: bottom center, 8px above the Bar. The map runs full-bleed behind
        // the floating Bar, so lift by its footprint (style.bottom below).
        'absolute left-1/2 -translate-x-1/2 z-20',
        // Flex layout: vertical stack with items right-aligned
        'flex flex-col gap-2 items-end',
        // Animation: fade in/out with Tailwind transitions
        'transition-opacity duration-200 ease-in-out',
        isVisible ? 'opacity-100' : 'opacity-0 pointer-events-none',
        className,
      )}
      style={{ bottom: getBarClearance(8) }}
      // Prevent interaction when hidden (inert handles focus, a11y, and pointer events)
      inert={!isVisible ? true : undefined}
      // Prevent clicks from propagating to map (which would close the panel)
      onClick={stopPropagation}
      onPointerDown={stopPropagation}
    >
      {/* No lineage (tree page) button: one way on from the map keeps the choice simple.
          The note itself opens the detail page, which links on to the lineage. */}
      {/* Message Row - horizontal layout */}
      <div className="flex items-center">
        {/* Fusen component for displaying token message. For NFTs it links to the item page:
            the link carries the whole name (message + tree position) and the note inside is
            decorative, so assistive tech hears the message once and no live region sits inside
            a link. (Named from content, the per-character grid would read as spaced letters.) */}
        {isSignal ? (
          <div className="block">
            <Fusen text={displayToken.message} pageId={pageId} autoScroll={true} size="default" />
          </div>
        ) : (
          <Link
            href={itemUrl}
            aria-label={t('aria.open', {
              text: displayToken.message,
              treeId: displayToken.treeId,
              index: displayToken.numericTreeIndex,
            })}
            className="block no-underline text-inherit"
          >
            <Fusen
              text={displayToken.message}
              pageId={pageId}
              // The eyes say the note opens the detail page (signals have none)
              footerEnd={<EyesIcon size={14} className="inline-block align-[-0.22em]" />}
              autoScroll={true}
              size="default"
              decorative
            />
          </Link>
        )}

        {/* Close button with negative margin to overlap border */}
        <IconButton
          ref={closeButtonRef}
          icon={<CloseIcon />}
          variant="white"
          size="lg"
          onClick={handleClose}
          aria-label={tCommon('close')}
          className="-ml-0.5"
        />
      </div>
    </div>
  );
}

NFTDetailPanel.displayName = 'NFTDetailPanel';
