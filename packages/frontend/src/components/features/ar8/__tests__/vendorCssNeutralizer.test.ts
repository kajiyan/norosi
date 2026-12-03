/**
 * vendorCssNeutralizer の単体テスト。
 *
 * 対象: /ar8 で vendored xrextras.js が注入する unlayered
 * `* { font-family: inherit; box-sizing: inherit; }`（アプリの @layer 化された
 * Tailwind カスケード全体に勝ち、iOS Safari のクロームを Serif 化する）を
 * CSSOM で外科的に除去するモジュール。
 */
import { attachVendorCssNeutralizer, scrubVendorGlobalCss } from '../vendorCssNeutralizer';

const HOSTILE_CSS = '* {\n  font-family: inherit;\n  box-sizing: inherit;\n}';

describe('vendorCssNeutralizer', () => {
  const appended: HTMLStyleElement[] = [];

  const appendStyle = (css: string): HTMLStyleElement => {
    const el = document.createElement('style');
    el.textContent = css;
    document.head.appendChild(el);
    appended.push(el);
    return el;
  };

  const flushObserver = async () => {
    // MutationObserver のコールバックは非同期（microtask）配送。
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const styleRuleAt = (el: HTMLStyleElement, index = 0): CSSStyleRule =>
    el.sheet!.cssRules[index] as CSSStyleRule;

  afterEach(() => {
    for (const el of appended.splice(0)) el.remove();
  });

  it('removes the hostile wildcard declarations and preserves co-located rules', () => {
    const el = appendStyle(`${HOSTILE_CSS}\n.other { color: red; }`);

    scrubVendorGlobalCss();

    const wildcard = styleRuleAt(el, 0);
    expect(wildcard.style.getPropertyValue('font-family')).toBe('');
    expect(wildcard.style.getPropertyValue('box-sizing')).toBe('');
    const other = styleRuleAt(el, 1);
    expect(other.selectorText).toBe('.other');
    expect(other.style.getPropertyValue('color')).toBe('red');
  });

  it('leaves unrelated `*` rules and non-`*` font rules untouched', () => {
    const margin = appendStyle('* { margin: 0; }');
    const body = appendStyle('body { font-family: serif; }');

    scrubVendorGlobalCss();

    expect(styleRuleAt(margin).style.getPropertyValue('margin')).toBe('0');
    expect(styleRuleAt(body).style.getPropertyValue('font-family')).toBe('serif');
  });

  it('is idempotent (repeated scrub and attach/cleanup cycles do not throw)', () => {
    const el = appendStyle(HOSTILE_CSS);

    scrubVendorGlobalCss();
    scrubVendorGlobalCss();
    const cleanupA = attachVendorCssNeutralizer();
    cleanupA();
    const cleanupB = attachVendorCssNeutralizer();
    cleanupB();

    expect(styleRuleAt(el).style.getPropertyValue('font-family')).toBe('');
  });

  it('scrubs styles injected AFTER attach via the head observer', async () => {
    const cleanup = attachVendorCssNeutralizer();
    try {
      const late = appendStyle(HOSTILE_CSS);
      await flushObserver();

      expect(styleRuleAt(late).style.getPropertyValue('font-family')).toBe('');
      expect(styleRuleAt(late).style.getPropertyValue('box-sizing')).toBe('');
    } finally {
      cleanup();
    }
  });

  it('stops observing after cleanup (scrub itself stays permanent by design)', async () => {
    const cleanup = attachVendorCssNeutralizer();
    cleanup();

    const late = appendStyle(HOSTILE_CSS);
    await flushObserver();

    expect(styleRuleAt(late).style.getPropertyValue('font-family')).toBe('inherit');
    expect(styleRuleAt(late).style.getPropertyValue('box-sizing')).toBe('inherit');
  });

  it('tolerates unreadable (cross-origin) sheets and still scrubs the rest', () => {
    const blocked = appendStyle('.blocked { color: blue; }');
    Object.defineProperty(blocked.sheet!, 'cssRules', {
      get() {
        throw new DOMException('SecurityError: cross-origin stylesheet', 'SecurityError');
      },
    });
    const hostile = appendStyle(HOSTILE_CSS);

    expect(() => scrubVendorGlobalCss()).not.toThrow();
    expect(styleRuleAt(hostile).style.getPropertyValue('font-family')).toBe('');
  });
});
