/**
 * @jest-environment node
 *
 * SSR no-op contract (Issue #156 PR-B): analytics is a browser-only side
 * effect. In a real server environment (no window at all), track() /
 * trackThrottled() must return before any payload construction — no throw,
 * no sanitizer work, no dataLayer push.
 */
jest.mock('../productionSanitizer', () => {
  const actual = jest.requireActual('../productionSanitizer');
  return {
    ...actual,
    sanitizeProductionRoute: jest.fn(actual.sanitizeProductionRoute),
  };
});
jest.mock('../gtm', () => ({ pushToDataLayer: jest.fn() }));

import { tracker } from '../tracker';
import { sanitizeProductionRoute } from '../productionSanitizer';
import { pushToDataLayer } from '../gtm';

describe('tracker SSR no-op (node environment — no window)', () => {
  it('track()/trackThrottled() neither throw nor call the sanitizer or pushToDataLayer', () => {
    expect(typeof window).toBe('undefined'); // real SSR condition

    expect(() => tracker.track('ar_view', { duration_sec: 1 })).not.toThrow();
    expect(() =>
      tracker.trackThrottled('map_view', { duration_sec: 1, viewport_zoom: 10 }),
    ).not.toThrow();

    expect(sanitizeProductionRoute as jest.Mock).not.toHaveBeenCalled();
    expect(pushToDataLayer as jest.Mock).not.toHaveBeenCalled();
  });
});
