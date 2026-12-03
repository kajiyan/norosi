'use client';

import { useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/Toast';
import { getPathname } from '@/i18n/navigation';
import { buildItemUrl } from '@/lib/chain/tokenUrls';
import { copyText } from '@/lib/clipboard';

/**
 * Share a token's item page URL: the OS share sheet where the browser has one,
 * otherwise copy the URL and confirm with a toast. Call it straight from a click
 * handler — both APIs need user activation.
 */
export function useShareToken() {
  const t = useTranslations('Common');
  const locale = useLocale();
  const { addToast } = useToast();

  return useCallback(
    async (tokenId: string) => {
      const url = new URL(
        getPathname({ href: buildItemUrl(tokenId), locale }),
        window.location.origin,
      ).toString();

      if (navigator.share) {
        try {
          await navigator.share({ url });
          return;
        } catch (error) {
          // The user closed the sheet, or tapped again while it was still open —
          // nothing to report either way.
          if (
            error instanceof DOMException &&
            (error.name === 'AbortError' || error.name === 'InvalidStateError')
          ) {
            return;
          }
          // Any other refusal (e.g. NotAllowedError) falls through to the copy path.
        }
      }

      addToast(
        (await copyText(url))
          ? { type: 'success', message: t('linkCopied') }
          : { type: 'error', message: t('linkCopyFailed') },
      );
    },
    [addToast, locale, t],
  );
}
