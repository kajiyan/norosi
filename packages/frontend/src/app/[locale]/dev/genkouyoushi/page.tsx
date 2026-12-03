import { notFound } from 'next/navigation';
import { GenkouyoushiHarness } from './GenkouyoushiHarness';

/**
 * Genkouyoushi（Mint メッセージ入力）の実ブラウザ検証ページ
 *
 * e2e/genkouyoushi-input.spec.ts が実 Chromium（+ Mobile Chrome = Android UA）で
 * キー入力・CDP 注入の IME・カット等を打ち、確定本文（onChange）と textarea を検証する。
 * jsdom では React の onBeforeInput（textInput 合成）周りの実挙動を再現できないため、
 * この経路の回帰はここでしか捕まえられない。
 *
 * dev サーバー専用: production ビルドでは明示フラグなしに 404
 * （norosi-parity と同じ dev ページ共通フラグ）。`?value=` で prefilled 状態を再現できる。
 */
export default async function GenkouyoushiDevPage({
  searchParams,
}: {
  searchParams: Promise<{ value?: string }>;
}) {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_ENABLE_PARITY_PAGE !== '1') {
    notFound();
  }
  const { value } = await searchParams;
  return <GenkouyoushiHarness initialValue={typeof value === 'string' ? value : ''} />;
}
