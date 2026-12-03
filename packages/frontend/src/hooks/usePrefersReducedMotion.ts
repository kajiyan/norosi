import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * OS の「視差効果を減らす」設定を呼び出し時点で読む（非リアクティブ）
 *
 * 一発きりの命令的アニメーション（scrollTo / scrollIntoView / RAF パン）の
 * 開始判断用。レンダリングに反映する場合はフック版を使うこと。
 */
export function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia(QUERY).matches;
}

/**
 * OS の「視差効果を減らす」設定を監視するフック
 *
 * SSR では false（アニメーションあり）で初期化し、クライアントで
 * matchMedia の現在値と変更イベントに追従する。
 * Toast.tsx にあったインライン実装を共有フックとして抽出したもの。
 */
export function usePrefersReducedMotion(): boolean {
  // SSR-safe lazy initialization: Check on first render if window exists
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia(QUERY).matches;
  });

  // Reactive reduced motion preference - responds to system setting changes
  useEffect(() => {
    const mediaQuery = window.matchMedia(QUERY);
    setPrefersReducedMotion(mediaQuery.matches);

    const handler = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  return prefersReducedMotion;
}
