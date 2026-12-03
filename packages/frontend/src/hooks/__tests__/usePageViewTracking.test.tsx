import { renderHook } from '@testing-library/react';
import { usePageViewTracking } from '../usePageViewTracking';
import { tracker } from '@/lib/analytics';

// usePathname is the only navigation dependency.
let mockPathname = '/';
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

/**
 * PR-B (Issue #156): exactly one page_view after the initial client mount and
 * one per route change, on EVERY host. The old production first-render skip
 * (needed while the Google tag's automatic page_view was live) is gone — the
 * production Google tag now runs with send_page_view=false, so the manual
 * event is the canonical page view everywhere. Host-specific sanitization is
 * the tracker's job (tracker.production.test.ts), not this hook's.
 */
describe('usePageViewTracking — one page_view per mount and per route change', () => {
  let trackSpy: jest.SpyInstance;

  beforeEach(() => {
    mockPathname = '/';
    trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});
  });

  afterEach(() => {
    trackSpy.mockRestore();
  });

  const pageViewCalls = () => trackSpy.mock.calls.filter((c) => c[0] === 'page_view');

  it('fires the landing page_view exactly once on the initial mount', () => {
    renderHook(() => usePageViewTracking());

    expect(trackSpy).toHaveBeenCalledWith('page_view', {
      page_path: '/',
      page_title: document.title,
    });
    expect(pageViewCalls()).toHaveLength(1);
  });

  it('does not duplicate on re-renders with the same pathname', () => {
    const { rerender } = renderHook(() => usePageViewTracking());
    rerender();
    rerender();

    expect(pageViewCalls()).toHaveLength(1);
  });

  it('fires exactly once per route change', () => {
    const { rerender } = renderHook(() => usePageViewTracking());
    expect(pageViewCalls()).toHaveLength(1); // landing

    mockPathname = '/ar';
    rerender();

    expect(trackSpy).toHaveBeenCalledWith('page_view', {
      page_path: '/ar',
      page_title: document.title,
    });
    expect(pageViewCalls()).toHaveLength(2);

    mockPathname = '/privacy';
    rerender();
    expect(pageViewCalls()).toHaveLength(3);
  });

  it('passes the raw pathname through — sanitization is the tracker transform’s job', () => {
    mockPathname = '/@35.681236,139.767125,16z';

    renderHook(() => usePageViewTracking());

    // The hook itself forwards the raw path; on production hosts the tracker
    // overwrites it with the route template before any dataLayer push.
    expect(trackSpy).toHaveBeenCalledWith('page_view', {
      page_path: '/@35.681236,139.767125,16z',
      page_title: document.title,
    });
  });

  // The map rewrites its `/@lat,lng,zoomz` segment on every pan (useMapNavigation).
  it('does not fire again when only the map coords segment changes', () => {
    const { rerender } = renderHook(() => usePageViewTracking());
    mockPathname = '/@35.6812,139.7671,15z';
    rerender();
    mockPathname = '/@35.7,139.8,14.37z';
    rerender();
    expect(pageViewCalls()).toHaveLength(1);

    mockPathname = '/ar/@35.7,139.8,14.37z';
    rerender();
    expect(pageViewCalls()).toHaveLength(2);
  });
});
