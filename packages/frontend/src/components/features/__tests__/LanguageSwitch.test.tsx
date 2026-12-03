import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { LanguageSwitch } from '../LanguageSwitch';

let mockPathname = '/';
jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  usePathname: () => mockPathname,
}));

// jsdom cannot navigate; the switch reloads through hardReplace (location.replace).
const mockHardReplace = jest.fn();
jest.mock('@/lib/navigation/arBoundary', () => ({
  ...jest.requireActual('@/lib/navigation/arBoundary'),
  hardReplace: (path: string) => mockHardReplace(path),
}));

const mockAddToast = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ addToast: mockAddToast }) }));

const fetchMock = jest.fn();

/** Puts the browser on `url` and renders the switch in that URL's locale. */
function renderAt(url: string, onSwitch = jest.fn()) {
  window.history.replaceState({}, '', url);
  const locale = /^\/en(?:[/?#]|$)/.test(url) ? 'en' : 'ja';
  mockPathname = new URL(url, 'http://localhost').pathname;
  const { unmount } = render(
    <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
      <LanguageSwitch onSwitch={onSwitch} />
    </NextIntlClientProvider>,
  );
  return { onSwitch, nav: screen.getByRole('navigation'), unmount };
}

describe('LanguageSwitch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockResolvedValue({ ok: true, status: 204 });
    global.fetch = fetchMock;
  });

  afterEach(() => {
    delete (window as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent;
  });

  it('shows 日本語 ・ English: the current language is marked, not a link; the other links to this page', () => {
    const { nav } = renderAt('/en');
    expect(nav).toHaveAccessibleName('Language');
    expect(nav).toHaveTextContent('日本語・English');

    const current = within(nav).getByText('English');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).toHaveAttribute('lang', 'en');
    expect(current.closest('a')).toBeNull();

    const other = within(nav).getByRole('link', { name: '日本語' });
    expect(other).toHaveAttribute('href', '/');
    expect(other).toHaveAttribute('lang', 'ja');
    expect(other).toHaveAttribute('hreflang', 'ja');
    expect(within(nav).getAllByRole('link')).toHaveLength(1);

    expect(within(nav).getByText('・')).toHaveAttribute('aria-hidden', 'true');
  });

  describe('when the visitor moves on while the choice is saving', () => {
    /** A /api/locale response that arrives when `respond` is called. */
    function slowSave() {
      let respond!: () => void;
      fetchMock.mockReturnValueOnce(
        new Promise((resolve) => {
          respond = () => resolve({ ok: true, status: 204 });
        }),
      );
      return () => act(async () => respond());
    }

    it('does not navigate after the URL changed', async () => {
      const respond = slowSave();
      const { nav, onSwitch } = renderAt('/en/privacy');
      fireEvent.click(within(nav).getByRole('link', { name: '日本語' }));
      window.history.pushState({}, '', '/en/collection');
      await respond();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onSwitch).not.toHaveBeenCalled();
      expect(mockHardReplace).not.toHaveBeenCalled();
    });

    it('does not navigate while the closed dialog is still animating out', async () => {
      const respond = slowSave();
      const { nav, onSwitch } = renderAt('/en');
      fireEvent.click(within(nav).getByRole('link', { name: '日本語' }));
      nav.parentElement?.setAttribute('data-state', 'closed');
      await respond();
      expect(onSwitch).not.toHaveBeenCalled();
      expect(mockHardReplace).not.toHaveBeenCalled();
    });

    it('does not navigate after the dialog closed', async () => {
      const respond = slowSave();
      const { nav, onSwitch, unmount } = renderAt('/en');
      fireEvent.click(within(nav).getByRole('link', { name: '日本語' }));
      unmount();
      await respond();
      expect(onSwitch).not.toHaveBeenCalled();
      expect(mockHardReplace).not.toHaveBeenCalled();
    });
  });

  it('English → 日本語: saves the choice, then reloads the same map URL in Japanese', async () => {
    const { nav, onSwitch } = renderAt('/en/@35.6,139.7,15z?foo=1#x');
    expect(within(nav).getByRole('link', { name: '日本語' })).toHaveAttribute(
      'href',
      '/@35.6,139.7,15z',
    );

    await userEvent.click(within(nav).getByRole('link', { name: '日本語' }));

    await waitFor(() => expect(mockHardReplace).toHaveBeenCalledWith('/@35.6,139.7,15z?foo=1#x'));
    expect(fetchMock).toHaveBeenCalledWith('/api/locale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"locale":"ja"}',
    });
    // The reopen flag is written before the page goes away.
    expect(onSwitch.mock.invocationCallOrder[0]).toBeLessThan(
      mockHardReplace.mock.invocationCallOrder[0],
    );
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('日本語 → English: reloads the same page under /en', async () => {
    const { nav } = renderAt('/collection/0xAbC');
    expect(nav).toHaveAccessibleName('言語');
    expect(within(nav).getByText('日本語')).toHaveAttribute('aria-current', 'true');

    await userEvent.click(within(nav).getByRole('link', { name: 'English' }));

    await waitFor(() => expect(mockHardReplace).toHaveBeenCalledWith('/en/collection/0xAbC'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/locale',
      expect.objectContaining({ body: '{"locale":"en"}' }),
    );
  });

  it('never builds a protocol-relative target from a crafted //host path', async () => {
    const { nav } = renderAt('/en//evil.example');
    await userEvent.click(within(nav).getByRole('link', { name: '日本語' }));
    await waitFor(() => expect(mockHardReplace).toHaveBeenCalledWith('/evil.example'));
  });

  it.each([
    ['the server refuses', () => fetchMock.mockResolvedValue({ ok: false, status: 500 })],
    ['the request fails', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('%s → an error toast, and the page stays', async (_, fail) => {
    fail();
    const { nav, onSwitch } = renderAt('/');
    await userEvent.click(within(nav).getByRole('link', { name: 'English' }));

    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({
        type: 'error',
        message: '言語を切り替えられませんでした。もう一度お試しください。',
      }),
    );
    expect(mockHardReplace).not.toHaveBeenCalled();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('a modified click is left to the browser (new tab), with nothing saved', async () => {
    const { nav } = renderAt('/en');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(within(nav).getByRole('link', { name: '日本語' }));
    await user.keyboard('{/Control}');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockHardReplace).not.toHaveBeenCalled();
  });

  it('mousedown (middle-click, Ctrl/Cmd-click) points the new-tab link at the full target, hash included', () => {
    const { nav } = renderAt('/en/privacy#browser-transmissions');
    const link = within(nav).getByRole('link', { name: '日本語' });
    expect(link).toHaveAttribute('href', '/privacy');
    fireEvent.mouseDown(link, { button: 1 });
    expect(link).toHaveAttribute('href', '/privacy#browser-transmissions');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a modified click without mousedown (Ctrl/Cmd+Enter) does the same', () => {
    const { nav } = renderAt('/en?foo=1');
    const link = within(nav).getByRole('link', { name: '日本語' });
    fireEvent.click(link, { ctrlKey: true });
    expect(link).toHaveAttribute('href', '/?foo=1');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockHardReplace).not.toHaveBeenCalled();
  });
});
