/**
 * useHardExitFromArRoute の単体テスト — AR ルートのルートスコープヘッダ
 * （/ar8 = enforcing CSP）が chrome の soft-nav（Next <Link>）で他ルートへ
 * 持ち越されないよう、ルート外への内部リンククリックを hard navigation に
 * 変換する capture リスナー。（旧 /ar の COI 版ガードは ONNX 撤去で退役 —
 * git tag `onnx-skyseg-final`。）
 */
import { renderHook } from '@testing-library/react';

import { useHardExitFromArRoute } from '@/hooks/useHardExitFromArRoute';

const mockHardNavigate = jest.fn();
jest.mock('@/lib/navigation/arBoundary', () => ({
  hardNavigate: (path: string) => mockHardNavigate(path),
}));

describe.each([['/ar' as const]])('useHardExitFromArRoute(%s)', (prefix) => {
  let anchor: HTMLAnchorElement;
  // jsdom implements anchor activation as "Not implemented: navigation" noise;
  // a bubble-phase catcher suppresses it for the skip cases (the hook itself
  // preventDefaults the intercepted ones at capture).
  const suppress = (e: Event) => e.preventDefault();

  beforeEach(() => {
    mockHardNavigate.mockClear();
    // Put jsdom's location on the route the hook is mounted on so the
    // hash-only / stays-within-route conditions behave as in production.
    window.history.pushState({}, '', prefix);
    anchor = document.createElement('a');
    document.body.appendChild(anchor);
    document.addEventListener('click', suppress);
  });

  afterEach(() => {
    document.removeEventListener('click', suppress);
    anchor.remove();
  });

  const click = (init: MouseEventInit = {}) => {
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  };

  it(`converts a plain internal click that LEAVES ${prefix} into hardNavigate`, () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = '/collection/0xabc';
    click();
    expect(mockHardNavigate).toHaveBeenCalledWith('/collection/0xabc');
    unmount();
  });

  it('preserves search + hash on the hard exit', () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = '/?action=mint#top';
    click();
    expect(mockHardNavigate).toHaveBeenCalledWith('/?action=mint#top');
    unmount();
  });

  it.each([
    ['metaKey (new-tab intent)', { metaKey: true }],
    ['ctrlKey', { ctrlKey: true }],
    ['shiftKey', { shiftKey: true }],
    ['non-left button', { button: 1 }],
  ])('skips %s clicks', (_label, init) => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = '/collection/0xabc';
    click(init as MouseEventInit);
    expect(mockHardNavigate).not.toHaveBeenCalled();
    unmount();
  });

  it('skips target="_blank" and download links', () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = '/collection/0xabc';
    anchor.target = '_blank';
    click();
    anchor.target = '';
    anchor.setAttribute('download', '');
    click();
    expect(mockHardNavigate).not.toHaveBeenCalled();
    unmount();
  });

  it('skips external origins', () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = 'https://example.com/elsewhere';
    click();
    expect(mockHardNavigate).not.toHaveBeenCalled();
    unmount();
  });

  it(`skips navigations that stay within ${prefix}`, () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    anchor.href = `${prefix}/@35.6,139.7,16z`;
    click();
    expect(mockHardNavigate).not.toHaveBeenCalled();
    unmount();
  });

  it('stops intercepting after unmount', () => {
    const { unmount } = renderHook(() => useHardExitFromArRoute(prefix));
    unmount();
    anchor.href = '/collection/0xabc';
    click();
    expect(mockHardNavigate).not.toHaveBeenCalled();
  });
});

describe('prefix boundary (sibling paths are exits, not swallowed)', () => {
  const suppress = (e: Event) => e.preventDefault();
  let anchor: HTMLAnchorElement;

  beforeEach(() => {
    mockHardNavigate.mockClear();
    anchor = document.createElement('a');
    document.body.appendChild(anchor);
    document.addEventListener('click', suppress);
  });

  afterEach(() => {
    document.removeEventListener('click', suppress);
    anchor.remove();
  });

  const click = () =>
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

  it('/ar → /ar8 (the retired migration alias, a 308 back to /ar) is still an EXIT', () => {
    window.history.pushState({}, '', '/ar');
    const { unmount } = renderHook(() => useHardExitFromArRoute('/ar'));
    anchor.href = '/ar8/@35.6,139.7,16z';
    click();
    expect(mockHardNavigate).toHaveBeenCalledWith('/ar8/@35.6,139.7,16z');
    unmount();
  });

  it('/archive is NOT swallowed by the /ar prefix (slash-boundary check)', () => {
    window.history.pushState({}, '', '/ar');
    const { unmount } = renderHook(() => useHardExitFromArRoute('/ar'));
    anchor.href = '/archive/deeper';
    click();
    expect(mockHardNavigate).toHaveBeenCalledWith('/archive/deeper');
    unmount();
  });
});
