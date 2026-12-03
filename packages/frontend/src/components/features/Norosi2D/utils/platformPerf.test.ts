/**
 * @fileoverview Unit tests for platform-specific performance helpers
 */

import {
  isIOSWebKit,
  clearPlatformPerfCache,
  getDefaultFrameInterval,
  createFrameGate,
  getSmokeRendererMode,
} from './platformPerf';
import { IOS_ANIMATION_FPS_CAP } from '../constants';

const IPHONE = {
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)',
  platform: 'iPhone',
  maxTouchPoints: 5,
};
const DESKTOP_CHROME = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0',
  platform: 'Win32',
  maxTouchPoints: 0,
};

/** jsdom には WebGL が無いので getContext を差し替える */
function mockWebGL2(available: boolean) {
  return jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation((contextId: string) => {
      if (contextId !== 'webgl2' || !available) return null;
      return { getExtension: () => null } as unknown as RenderingContext;
    });
}

function setSearch(search: string) {
  window.history.replaceState({}, '', `/${search}`);
}

/**
 * navigator のプロパティを一時的に差し替えるヘルパ
 */
function mockNavigator(props: { userAgent?: string; platform?: string; maxTouchPoints?: number }) {
  const descriptors: Array<[string, PropertyDescriptor | undefined]> = [];
  (Object.keys(props) as Array<keyof typeof props>).forEach((key) => {
    descriptors.push([key, Object.getOwnPropertyDescriptor(navigator, key)]);
    Object.defineProperty(navigator, key, { value: props[key], configurable: true });
  });
  return () => {
    descriptors.forEach(([key, descriptor]) => {
      if (descriptor) {
        Object.defineProperty(navigator, key, descriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>)[key];
      }
    });
  };
}

describe('platformPerf', () => {
  describe('isIOSWebKit', () => {
    let restore: (() => void) | null = null;

    beforeEach(() => {
      clearPlatformPerfCache();
    });

    afterEach(() => {
      restore?.();
      restore = null;
      clearPlatformPerfCache();
    });

    it('should detect iPhone user agents', () => {
      restore = mockNavigator({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      });
      expect(isIOSWebKit()).toBe(true);
    });

    it('should detect iPadOS reporting a macOS user agent (MacIntel + touch)', () => {
      restore = mockNavigator({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      });
      expect(isIOSWebKit()).toBe(true);
    });

    it('should not detect desktop macOS Safari (no touch points)', () => {
      restore = mockNavigator({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      });
      expect(isIOSWebKit()).toBe(false);
    });

    it('should not detect desktop Chrome', () => {
      restore = mockNavigator({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 0,
      });
      expect(isIOSWebKit()).toBe(false);
    });

    it('should cache the result until cleared', () => {
      restore = mockNavigator({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)',
        platform: 'iPhone',
        maxTouchPoints: 5,
      });
      expect(isIOSWebKit()).toBe(true);

      // UA が変わってもキャッシュが返る
      restore();
      restore = mockNavigator({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0',
        platform: 'Win32',
        maxTouchPoints: 0,
      });
      expect(isIOSWebKit()).toBe(true);

      clearPlatformPerfCache();
      expect(isIOSWebKit()).toBe(false);
    });
  });

  describe('getDefaultFrameInterval', () => {
    let restore: (() => void) | null = null;

    beforeEach(() => {
      clearPlatformPerfCache();
    });

    afterEach(() => {
      restore?.();
      restore = null;
      clearPlatformPerfCache();
    });

    it('should return 1/IOS_ANIMATION_FPS_CAP seconds on iOS WebKit', () => {
      restore = mockNavigator({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)',
        platform: 'iPhone',
        maxTouchPoints: 5,
      });
      expect(getDefaultFrameInterval()).toBeCloseTo(1 / IOS_ANIMATION_FPS_CAP);
    });

    it('should return null (no cap) elsewhere', () => {
      restore = mockNavigator({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0',
        platform: 'Win32',
        maxTouchPoints: 0,
      });
      expect(getDefaultFrameInterval()).toBeNull();
    });
  });

  describe('createFrameGate', () => {
    it('should always pass with a null interval', () => {
      const gate = createFrameGate(null);
      for (let n = 0; n < 10; n++) {
        expect(gate(n / 60)).toBe(true);
      }
    });

    it('should pass the first frame immediately', () => {
      const gate = createFrameGate(1 / 30);
      expect(gate(0.5)).toBe(true);
    });

    it('should render at 30fps on a 60Hz time series (60 renders over 2s)', () => {
      const gate = createFrameGate(1 / 30);
      gate(0); // 初回フレーム
      let rendered = 0;
      for (let n = 1; n <= 120; n++) {
        if (gate(n / 60)) rendered++;
      }
      expect(rendered).toBe(60); // 2秒 × 30fps
    });

    it('should render ~half the frames on a 120Hz time series (no 60Hz assumption)', () => {
      const gate = createFrameGate(1 / 30);
      gate(0);
      let rendered = 0;
      for (let n = 1; n <= 240; n++) {
        if (gate(n / 120)) rendered++;
      }
      expect(rendered).toBe(60); // 2秒 × 30fps（rAF 周波数に依存しない）
    });

    it('should not burst after a long gap (tab suspension)', () => {
      const gate = createFrameGate(1 / 30);
      gate(0);
      expect(gate(5)).toBe(true); // 5秒後: 1回だけ描画
      expect(gate(5 + 1 / 60)).toBe(false); // 直後のフレームはゲートされる
      expect(gate(5 + 2 / 60)).toBe(true); // interval 経過後に再開
    });
  });

  describe('getSmokeRendererMode', () => {
    let restore: (() => void) | null = null;
    let glSpy: jest.SpyInstance | null = null;

    beforeEach(() => {
      clearPlatformPerfCache();
      setSearch('');
    });

    afterEach(() => {
      restore?.();
      restore = null;
      glSpy?.mockRestore();
      glSpy = null;
      setSearch('');
      clearPlatformPerfCache();
    });

    it('defaults to webgl on iOS WebKit with WebGL2 available', () => {
      restore = mockNavigator(IPHONE);
      glSpy = mockWebGL2(true);
      expect(getSmokeRendererMode()).toBe('webgl');
    });

    it('defaults to css on iOS WebKit without WebGL2', () => {
      restore = mockNavigator(IPHONE);
      glSpy = mockWebGL2(false);
      expect(getSmokeRendererMode()).toBe('css');
    });

    it('defaults to css on non-iOS platforms', () => {
      restore = mockNavigator(DESKTOP_CHROME);
      glSpy = mockWebGL2(true);
      expect(getSmokeRendererMode()).toBe('css');
    });

    it('honors ?smoke=webgl on non-iOS platforms (parity harness)', () => {
      restore = mockNavigator(DESKTOP_CHROME);
      glSpy = mockWebGL2(true);
      setSearch('?smoke=webgl');
      expect(getSmokeRendererMode()).toBe('webgl');
    });

    it('honors ?smoke=css on iOS', () => {
      restore = mockNavigator(IPHONE);
      glSpy = mockWebGL2(true);
      setSearch('?smoke=css');
      expect(getSmokeRendererMode()).toBe('css');
    });

    it('downgrades ?smoke=webgl to css when WebGL2 is unavailable', () => {
      restore = mockNavigator(DESKTOP_CHROME);
      glSpy = mockWebGL2(false);
      setSearch('?smoke=webgl');
      expect(getSmokeRendererMode()).toBe('css');
    });

    it('caches the decision until cleared', () => {
      restore = mockNavigator(IPHONE);
      glSpy = mockWebGL2(true);
      expect(getSmokeRendererMode()).toBe('webgl');
      setSearch('?smoke=css');
      expect(getSmokeRendererMode()).toBe('webgl'); // キャッシュが返る
      clearPlatformPerfCache();
      expect(getSmokeRendererMode()).toBe('css');
    });
  });
});
