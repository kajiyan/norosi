import { notFound } from 'next/navigation';
import { Norosi3DStage } from './Norosi3DStage';

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * 3D 煙（norosiShaders.ts のリボンシェーダー）の調整・検証ページ
 *
 * 左にミントと同じ 2×16 の柱（平行投影で 80×640px）、右に同じ seed・色の WaveSVG
 * （= NFT の見た目）とスライダー。値は URL のクエリに同期するので、再読み込みや
 * 共有で同じ見た目を再現できる（キーは RIBBON_TUNABLES の名前 + lod / seed / color /
 * parent / text / bg）。e2e/norosi-3d-smoke.spec.ts が先端と芯をピクセルで検証する。
 *
 * dev サーバー専用: production ビルドでは明示フラグなしに 404
 * （norosi-parity と同じ dev ページ共通フラグ）。
 */
export default async function Norosi3DDevPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_ENABLE_PARITY_PAGE !== '1') {
    notFound();
  }
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === 'string') query[key] = value;
  }
  return <Norosi3DStage initialQuery={query} />;
}
