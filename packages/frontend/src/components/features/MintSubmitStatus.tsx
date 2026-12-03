'use client';

import { useTranslations } from 'next-intl';

/**
 * Screen-reader announcement for the mint / light / relay submit lock (Issue #214).
 *
 * While a submission is in flight the message textarea is `disabled` (and every
 * dialog control goes inert), but a disabled control is silent to assistive tech —
 * the screen-reader user gets no feedback that the field is locked. This is a
 * persistent, visually-hidden `role="status"` live region (WCAG ARIA22 / SC 4.1.3):
 * ONE stable DOM node whose text content toggles, so a screen reader treats each
 * change as a CONTENT UPDATE, never a region replacement. Mirrors the LocationStatus
 * pattern already used in the mint flow. `sr-only` because the visual cue already
 * exists (button spinner + inactive/hatched paper).
 *
 * The copy is a single fixed constant — deliberately NOT branched on wallet / flow
 * state. `active` is wired to the modal's `actualIsSubmitting`, which spans
 * prepareSubmit()/auth/weather/signature/broadcast/confirm AND the empty-text abort,
 * and the wallet/flow props are live (they can flip mid-submit). A stage- and
 * flow-independent message stays true at every point and avoids spurious
 * re-announcements. See Issue #214.
 *
 * Rendered from Mint.form.aria.submitting; this constant is the English source the
 * tests compare against.
 */
export const SUBMIT_LOCK_MESSAGE =
  'Submission in progress. The message field is temporarily locked.';

interface MintSubmitStatusProps {
  /** true while the mint / light / relay submission is in flight */
  active: boolean;
}

export function MintSubmitStatus({ active }: MintSubmitStatusProps) {
  const t = useTranslations('Mint.form.aria');
  // Persistent node (always rendered); only the text content toggles. Clearing to
  // '' is normally not announced.
  return (
    <div
      data-testid="mint-submit-status"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    >
      {active ? t('submitting') : ''}
    </div>
  );
}

export default MintSubmitStatus;
