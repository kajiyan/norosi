'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { ClientFailureIncident } from '@/lib/api/retryIssue';
import { copyText } from '@/lib/clipboard';

/**
 * PR1B-2b: one-line incident/support ID display with a copy affordance.
 *
 * Field reports hinge on the user being able to hand this ID to an operator,
 * so selection-by-hand (the previous plain <p>) is not enough on mobile. The
 * text format is kept byte-identical to the pre-existing display
 * ("Server incident ID: <id>" / "Client incident ID: <id>") so existing
 * tests and support documentation stay valid.
 */
export function CopyableIncidentId({
  incident,
  context,
}: {
  incident: ClientFailureIncident;
  /**
   * Attribution shown when MULTIPLE IDs are visible at once (e.g. "Current
   * mint request" vs "Retry gate") so the user copies the right one. Omitted
   * for the common single-ID case, keeping the historical text format.
   */
  context?: string;
}) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks the CURRENT incident so a clipboard write that resolves after the
  // incident changed cannot mark the new ID as copied (Codex P3).
  const incidentIdRef = useRef(incident.id);
  incidentIdRef.current = incident.id;

  // A new incident must never inherit the previous one's "Copied" state
  // (the component stays mounted in the retry banner across failures) —
  // the clipboard would still hold the OLD id.
  useEffect(() => {
    setCopied(false);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, [incident.id]);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
    },
    [],
  );

  const t = useTranslations('Shell.incident');
  const tCommon = useTranslations('Common');
  const hasContext = context ? 'yes' : 'no';

  const handleCopy = async () => {
    // Called directly from the click handler — the Clipboard API requires a
    // user-activation context (same pattern as ItemDetailTokenInfo).
    const copiedId = incident.id;
    // The ID stays selectable as text; copy failure needs no further UI.
    if (!(await copyText(copiedId))) return;
    // An obsolete write (incident changed mid-flight) must not confirm.
    if (incidentIdRef.current !== copiedId) return;
    setCopied(true);
    if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <p className="break-all text-xs">
      {/* The label+id text lives in its own span so existing exact-text test
          matchers ("Server incident ID: <id>") keep matching one element. */}
      <span>
        {t('line', {
          hasContext,
          context: context ?? '',
          source: incident.source,
          id: incident.id,
        })}
      </span>{' '}
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={t('copyLabel', { hasContext, context: context ?? '' })}
        className="ml-1 inline-flex items-center rounded border border-current px-1 text-[10px] uppercase tracking-wide opacity-80 hover:opacity-100"
      >
        {copied ? tCommon('copied') : tCommon('copy')}
      </button>
    </p>
  );
}
