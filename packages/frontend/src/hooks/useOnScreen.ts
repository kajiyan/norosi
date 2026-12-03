import { useEffect, useState, type RefObject } from 'react';

/**
 * After mount, an "off screen" report waits this long: a mount-time layout shift (a map
 * marker before the map attaches and positions it, a list batch settling) can report one for
 * an element that is in fact on screen.
 */
export const ON_SCREEN_SETTLE_MS = 600;

// One observer for every element that uses this (a collection page keeps every card it has
// scrolled past mounted)
const listeners = new Map<Element, (onScreen: boolean) => void>();
let observer: IntersectionObserver | null = null;

function sharedObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    (entries) => {
      // Oldest first, so a target's last entry in the batch is its current state
      for (const entry of entries) {
        listeners.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio > 0);
      }
    },
    { threshold: [0, 0.01] },
  );
  return observer;
}

/**
 * Whether the element is on screen, to stop its animation when it isn't. Off screen until a
 * report says otherwise, so an element mounted off screen never starts animating. "On screen"
 * applies at once; "off screen" within ON_SCREEN_SETTLE_MS of mount waits until then and
 * applies only if it is still the latest report.
 */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    let settled = false;
    let latest = false;
    const settleTimer = window.setTimeout(() => {
      settled = true;
      setOnScreen(latest);
    }, ON_SCREEN_SETTLE_MS);
    listeners.set(el, (now) => {
      latest = now;
      if (now || settled) setOnScreen(now);
    });
    const io = sharedObserver();
    io.observe(el);
    return () => {
      window.clearTimeout(settleTimer);
      listeners.delete(el);
      io.unobserve(el);
    };
  }, [ref]);

  return onScreen;
}
