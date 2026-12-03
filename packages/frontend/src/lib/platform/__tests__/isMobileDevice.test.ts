import { isMobileDevice, isIPadDesktopUa } from '../isMobileDevice';

/**
 * navigator モック(platformDetection.test.ts / platformPerf.test.ts と同じパターン)
 */
const mockNavigator = (overrides: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}) => {
  const { userAgent = '', platform = '', maxTouchPoints = 0 } = overrides;
  Object.defineProperty(window.navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'platform', {
    value: platform,
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  });
};

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
const IPAD_MOBILE_UA =
  'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const MAC_SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

describe('isMobileDevice', () => {
  it('returns false without navigator (SSR)', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'navigator');
    Object.defineProperty(window, 'navigator', { value: undefined, configurable: true });
    try {
      expect(isMobileDevice()).toBe(false);
      expect(isIPadDesktopUa()).toBe(false);
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'navigator', descriptor);
      }
    }
  });

  it('returns false for desktop Chrome', () => {
    mockNavigator({ userAgent: DESKTOP_CHROME_UA, platform: 'MacIntel', maxTouchPoints: 0 });
    expect(isMobileDevice()).toBe(false);
  });

  it('returns true for Android', () => {
    mockNavigator({ userAgent: ANDROID_UA, platform: 'Linux armv8l' });
    expect(isMobileDevice()).toBe(true);
  });

  it('returns true for iPhone', () => {
    mockNavigator({ userAgent: IPHONE_UA, platform: 'iPhone' });
    expect(isMobileDevice()).toBe(true);
  });

  it('returns true for iPad with a mobile UA', () => {
    mockNavigator({ userAgent: IPAD_MOBILE_UA, platform: 'iPad' });
    expect(isMobileDevice()).toBe(true);
  });

  it('does NOT flag iPadOS desktop UA (MacIntel) — that is isIPadDesktopUa territory', () => {
    mockNavigator({ userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 5 });
    expect(isMobileDevice()).toBe(false);
  });
});

describe('isIPadDesktopUa', () => {
  it('detects iPadOS masquerading as MacIntel via maxTouchPoints', () => {
    mockNavigator({ userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 5 });
    expect(isIPadDesktopUa()).toBe(true);
  });

  it('does not flag a real Mac (maxTouchPoints 0)', () => {
    mockNavigator({ userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 0 });
    expect(isIPadDesktopUa()).toBe(false);
  });

  it('does not flag non-Mac platforms regardless of touch points', () => {
    mockNavigator({ userAgent: DESKTOP_CHROME_UA, platform: 'Win32', maxTouchPoints: 10 });
    expect(isIPadDesktopUa()).toBe(false);
  });
});
