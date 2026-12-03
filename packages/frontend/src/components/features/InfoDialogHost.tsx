'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from '@/i18n/navigation';
import { withoutMapPosition } from '@/lib/coordinateUrl';
import { InfoDialogContent } from '@/components/features/InfoDialogContent';
import { BOT_USER_AGENT, splitLocale } from '@/i18n/config';

/** localStorage: the dialog has been shown once (written on every open). */
const SEEN_KEY = 'norosi-info-seen';
/** sessionStorage, one-shot: reopen the dialog after a language switch reloads the page. */
const REOPEN_KEY = 'norosi-info-reopen';

/**
 * Why the dialog opens with this page load: right after a language switch ('reopen'), or
 * on the first visit ('first'). Never for bots, on AR (camera start-up) or /privacy.
 * Unreadable storage counts as seen: without it the dialog would open on every load.
 * Runs in the first client render; the server always says no.
 */
function opensOnLoad(): 'reopen' | 'first' | null {
  if (typeof window === 'undefined') return null;
  try {
    if (sessionStorage.getItem(REOPEN_KEY)) return 'reopen';
  } catch {
    // Storage blocked: no reopen.
  }
  if (navigator.webdriver || BOT_USER_AGENT.test(navigator.userAgent)) return null;
  if (/^\/(?:ar|privacy)(?:\/|$)/.test(splitLocale(location.pathname).path)) return null;
  try {
    return localStorage.getItem(SEEN_KEY) === null ? 'first' : null;
  } catch {
    return null;
  }
}

/** Records that the dialog was shown; false when storage refuses the write (e.g. full). */
function rememberSeen(): boolean {
  try {
    localStorage.setItem(SEEN_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/**
 * Owns the Information dialog for every page (ClientLayout): the ⓘ buttons dispatch
 * `norosi:open-info`, and the first visit opens it once.
 */
export function InfoDialogHost() {
  const [openOnLoad] = useState(opensOnLoad);
  const [isOpen, setIsOpen] = useState(false);
  // Moving the map rewrites its `/@…` position in the pathname; that is not a navigation.
  const route = withoutMapPosition(usePathname());
  const lastRoute = useRef(route);

  const open = useCallback(() => {
    setIsOpen(true);
    rememberSeen(); // When storage refuses, the dialog still opens from ⓘ.
  }, []);

  useEffect(() => {
    if (openOnLoad === 'reopen') {
      try {
        sessionStorage.removeItem(REOPEN_KEY);
      } catch {
        // Storage blocked: nothing to consume.
      }
      // eslint-disable-next-line react-hooks/set-state-in-effect -- after hydration: the server HTML is closed
      open();
    } else if (openOnLoad === 'first' && rememberSeen()) {
      // Only once the record is saved: if storage refuses the write, auto-opening would
      // repeat on every load.
      setIsOpen(true);
    }
    window.addEventListener('norosi:open-info', open);
    return () => window.removeEventListener('norosi:open-info', open);
  }, [open, openOnLoad]);

  // On a new route (in-app navigation, Back/Forward) the dialog closes, as it did when it
  // lived in each page, and the first-visit check runs again: a visit that began on /privacy
  // gets the dialog on the first eligible page (leaving AR is an in-app navigation too —
  // Issue #386). The landing page keeps the first render's decision, and StrictMode's re-run
  // of this effect changes nothing.
  useEffect(() => {
    if (route === lastRoute.current) return;
    lastRoute.current = route;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reacts to a navigation
    setIsOpen(opensOnLoad() === 'first' && rememberSeen());
  }, [route]);

  const reopenAfterSwitch = useCallback(() => {
    try {
      sessionStorage.setItem(REOPEN_KEY, '1');
    } catch {
      // Storage blocked: the new page simply doesn't reopen the dialog.
    }
  }, []);

  return (
    <InfoDialogContent
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
      onLocaleSwitch={reopenAfterSwitch}
    />
  );
}
