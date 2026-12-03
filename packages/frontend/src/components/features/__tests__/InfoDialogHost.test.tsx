import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InfoDialogHost } from '../InfoDialogHost';

jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  usePathname: () => window.location.pathname,
}));

const mockHardReplace = jest.fn();
jest.mock('@/lib/navigation/arBoundary', () => ({
  ...jest.requireActual('@/lib/navigation/arBoundary'),
  hardReplace: (path: string) => mockHardReplace(path),
}));

const SEEN = 'norosi-info-seen';
const REOPEN = 'norosi-info-reopen';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

function setUserAgent(ua: string) {
  jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
}

/** Loads `url` in a fresh tab state and mounts the host, as the first client render does. */
function visit(url: string) {
  window.history.replaceState({}, '', url);
  return render(<InfoDialogHost />);
}

const dialog = () => screen.queryByRole('dialog');

describe('InfoDialogHost', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setUserAgent(IPHONE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete (navigator as { webdriver?: boolean }).webdriver;
  });

  describe('first visit', () => {
    it('opens once and records that it was shown', () => {
      visit('/');
      expect(dialog()).toBeInTheDocument();
      expect(localStorage.getItem(SEEN)).toBe('1');
    });

    it('stays closed on the next visit', () => {
      localStorage.setItem(SEEN, '1');
      visit('/');
      expect(dialog()).not.toBeInTheDocument();
    });

    it.each(['/en', '/collection/0xAbC', '/@35.6,139.7,15z'])('opens on %s', (url) => {
      visit(url);
      expect(dialog()).toBeInTheDocument();
    });

    it.each(['/ar', '/en/ar', '/ar/@35.6,139.7', '/privacy', '/en/privacy'])(
      'stays closed on %s',
      (url) => {
        visit(url);
        expect(dialog()).not.toBeInTheDocument();
        expect(localStorage.getItem(SEEN)).toBeNull();
      },
    );

    it('stays closed for automation (navigator.webdriver)', () => {
      Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true });
      visit('/');
      expect(dialog()).not.toBeInTheDocument();
    });

    it.each([
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Twitterbot/1.0',
      'facebookexternalhit/1.1;line-poker/1.0',
      'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
      'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
      'WhatsApp/2.23.20.0',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
      'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36',
    ])('stays closed for a bot or link preview: %s', (ua) => {
      setUserAgent(ua);
      visit('/');
      expect(dialog()).not.toBeInTheDocument();
    });

    it.each([
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 9; CUBOT P30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
    ])('opens for a person: %s', (ua) => {
      setUserAgent(ua);
      visit('/');
      expect(dialog()).toBeInTheDocument();
    });
  });

  describe('after in-app navigation', () => {
    /** A soft navigation: the URL changes and the persistent layout re-renders. */
    function navigate(rerender: (ui: React.ReactElement) => void, url: string) {
      act(() => {
        window.history.pushState({}, '', url);
      });
      rerender(<InfoDialogHost />);
    }

    it('opens on the first eligible page after landing on /privacy', () => {
      const { rerender } = visit('/privacy');
      expect(dialog()).not.toBeInTheDocument();
      navigate(rerender, '/');
      expect(dialog()).toBeInTheDocument();
      expect(localStorage.getItem(SEEN)).toBe('1');
    });

    it('closes an open dialog when the page changes (e.g. Back to /privacy)', () => {
      localStorage.setItem(SEEN, '1');
      const { rerender } = visit('/');
      act(() => {
        window.dispatchEvent(new CustomEvent('norosi:open-info'));
      });
      expect(dialog()).toBeInTheDocument();
      navigate(rerender, '/privacy');
      expect(dialog()).not.toBeInTheDocument();
    });

    it('stays closed when the dialog was already seen', () => {
      localStorage.setItem(SEEN, '1');
      const { rerender } = visit('/privacy');
      navigate(rerender, '/');
      expect(dialog()).not.toBeInTheDocument();
    });

    // The map writes its position into the URL (useMapNavigation) — on a first visit the
    // hotspot fly-in does so right after the dialog opened. That is not a navigation.
    it.each([
      ['/', '/@35.681200,139.767100,15z'],
      ['/en/@35.6,139.7,16z', '/en/@35.700000,139.800000,14.37z'],
    ])('keeps the dialog open when the map moves: %s → %s', (from, to) => {
      const { rerender } = visit(from);
      expect(dialog()).toBeInTheDocument();
      act(() => {
        window.history.replaceState(null, '', to);
      });
      rerender(<InfoDialogHost />);
      expect(dialog()).toBeInTheDocument();
    });
  });

  describe('storage that throws (blocked storage, private modes)', () => {
    it('does not crash, and does not auto-open (it could not remember that it did)', () => {
      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      visit('/');
      expect(dialog()).not.toBeInTheDocument();
    });

    it('does not auto-open when it can read but not write the record (e.g. full storage)', () => {
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      visit('/');
      expect(dialog()).not.toBeInTheDocument();
    });

    it('still opens from ⓘ when it cannot write the record', () => {
      localStorage.setItem(SEEN, '1');
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      visit('/');
      act(() => {
        window.dispatchEvent(new CustomEvent('norosi:open-info'));
      });
      expect(dialog()).toBeInTheDocument();
    });
  });

  it('opens from ⓘ (norosi:open-info) anywhere, AR included, and records it', () => {
    visit('/en/ar');
    expect(dialog()).not.toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new CustomEvent('norosi:open-info'));
    });
    expect(dialog()).toBeInTheDocument();
    expect(localStorage.getItem(SEEN)).toBe('1');
  });

  it('starts focus on Close; the language switch comes next, so Enter never switches language', async () => {
    visit('/');
    const open = screen.getByRole('dialog');
    await waitFor(() => expect(within(open).getByRole('button', { name: 'Close' })).toHaveFocus());
    await userEvent.tab();
    expect(within(open).getByRole('link', { name: '日本語' })).toHaveFocus();
  });

  it('has a link to the privacy policy that closes the dialog', async () => {
    visit('/');
    const link = within(screen.getByRole('dialog')).getByRole('link', { name: 'Privacy Policy' });
    expect(link).toHaveAttribute('href', '/en/privacy');
    await userEvent.click(link);
    expect(dialog()).not.toBeInTheDocument();
  });

  describe('after a language switch', () => {
    beforeEach(() => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      mockHardReplace.mockClear();
    });

    it('flags a reopen, which the next page consumes even on AR', async () => {
      localStorage.setItem(SEEN, '1');
      const { unmount } = visit('/en/ar');
      act(() => {
        window.dispatchEvent(new CustomEvent('norosi:open-info'));
      });
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('link', { name: '日本語' }),
      );
      await waitFor(() => expect(mockHardReplace).toHaveBeenCalledWith('/ar'));
      expect(sessionStorage.getItem(REOPEN)).toBe('1');
      unmount();

      visit('/ar');
      expect(dialog()).toBeInTheDocument();
      expect(sessionStorage.getItem(REOPEN)).toBeNull();
    });

    it('still switches when the flag cannot be written', async () => {
      visit('/en');
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('link', { name: '日本語' }),
      );
      await waitFor(() => expect(mockHardReplace).toHaveBeenCalledWith('/'));
    });
  });
});
