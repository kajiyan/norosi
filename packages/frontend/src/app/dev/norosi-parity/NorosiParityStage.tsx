'use client';

import dynamic from 'next/dynamic';
import type { GradientColorGroup } from '@/components/features/Norosi2D/types';

// Paper.js は DOM 必須のため SSR 無効（本番ページ群と同じパターン）
const Norosi2D = dynamic(
  () => import('@/components/features/Norosi2D').then((mod) => mod.Norosi2D),
  { ssr: false },
);

/**
 * 決定的な検証ステージ
 *
 * 波形ジオメトリの乱数は e2e 側が Math.random をシード付き PRNG に
 * 差し替えることで固定される。アニメーション位相は e2e 側の
 * reducedMotion エミュレーション（静止フレーム）で固定される。
 */
const PARITY_GRADIENTS: GradientColorGroup[] = [
  ['#B8B3FB', '#B8B3FB', '#96FFCD'],
  ['#96FFCD', '#FFB37B', '#B8B3FB'],
];

export function NorosiParityStage() {
  return (
    <main style={{ background: '#ffffff', padding: 24 }}>
      <div
        data-testid="parity-stage"
        style={{ position: 'relative', width: 420, height: 640, background: '#ffffff' }}
      >
        <Norosi2D
          canvasId="norosi-parity-canvas"
          containerized
          disableScroll
          gradientColors={PARITY_GRADIENTS}
          groupHeightRatio={[0.5, 0.5]}
          linesCount={12}
          strokeWidth={8}
          lineSpread={0.08}
          groupWaveCounts={[7, 5]}
          groupParentWaveCounts={[3, 0]}
        />
      </div>
    </main>
  );
}
