import {
  isAndroid,
  isAndroidChrome,
  isIOS,
  getPlatformInfo,
  isIOSCompositionModeEnabled,
  clearPlatformCache,
} from './platformDetection';

/**
 * navigator モック（Norosi2D/utils/platformPerf.test.ts と同じパターン）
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
const MAC_SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

describe('platformDetection: isIOS / iOS composition mode gate', () => {
  beforeEach(() => {
    clearPlatformCache();
  });

  afterEach(() => {
    clearPlatformCache();
  });

  it('detects iPhone', () => {
    mockNavigator({ userAgent: IPHONE_UA, platform: 'iPhone' });
    expect(isIOS()).toBe(true);
    expect(getPlatformInfo().isIOS).toBe(true);
    expect(isIOSCompositionModeEnabled()).toBe(true); // flag は既定 ON
  });

  it('detects iPadOS 13+ masquerading as MacIntel via maxTouchPoints', () => {
    mockNavigator({ userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 5 });
    expect(isIOS()).toBe(true);
    expect(isIOSCompositionModeEnabled()).toBe(true);
  });

  it('does NOT flag desktop macOS Safari (no touch points)', () => {
    mockNavigator({ userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 0 });
    expect(isIOS()).toBe(false);
    expect(isIOSCompositionModeEnabled()).toBe(false);
  });

  it('does NOT flag Android (and Android detection is unaffected by the iOS addition)', () => {
    mockNavigator({ userAgent: ANDROID_CHROME_UA, platform: 'Linux armv8l' });
    expect(isIOS()).toBe(false);
    expect(isAndroid()).toBe(true);
    expect(isAndroidChrome()).toBe(true);
    expect(isIOSCompositionModeEnabled()).toBe(false);
  });

  it('does NOT flag desktop Chrome', () => {
    mockNavigator({ userAgent: DESKTOP_CHROME_UA, platform: 'MacIntel', maxTouchPoints: 0 });
    expect(isIOS()).toBe(false);
    expect(isIOSCompositionModeEnabled()).toBe(false);
  });

  it('caches platform info until clearPlatformCache()', () => {
    mockNavigator({ userAgent: IPHONE_UA, platform: 'iPhone' });
    expect(getPlatformInfo().isIOS).toBe(true);
    // UA を変えてもキャッシュが生きている
    mockNavigator({ userAgent: DESKTOP_CHROME_UA, platform: 'MacIntel' });
    expect(getPlatformInfo().isIOS).toBe(true);
    clearPlatformCache();
    expect(getPlatformInfo().isIOS).toBe(false);
  });

  it('returns false when the feature flag is disabled (rollback path)', () => {
    jest.isolateModules(() => {
      jest.doMock('../constants', () => {
        const actual = jest.requireActual('../constants');
        return {
          ...actual,
          GENKOUYOUSHI_IOS: { ...actual.GENKOUYOUSHI_IOS, enabled: false },
        };
      });
      mockNavigator({ userAgent: IPHONE_UA, platform: 'iPhone' });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('./platformDetection');
      mod.clearPlatformCache();
      expect(mod.isIOS()).toBe(true);
      expect(mod.isIOSCompositionModeEnabled()).toBe(false);
    });
  });
});
