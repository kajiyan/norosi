import { notFound } from 'next/navigation';
import { NorosiParityStage } from './NorosiParityStage';

/**
 * Norosi2D WebGL/CSS レンダラのパリティ検証ページ（Issue #290）
 *
 * e2e/norosi-smoke-parity.spec.ts が `?smoke=css` と `?smoke=webgl` で
 * 同一シードの煙をスクリーンショットし pixel-diff する。
 * dev サーバー専用: production ビルドでは明示フラグなしに 404。
 */
export default function NorosiParityPage() {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_ENABLE_PARITY_PAGE !== '1') {
    notFound();
  }
  return <NorosiParityStage />;
}
