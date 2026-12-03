# StaticMap コンポーネント（ラスタータイル方式）

## 概要

`StaticMap` は指定座標の地図を PNG 画像として表示するコンポーネントです。詳細ページ（ItemDetail）と Collection ページで使用されます。

画像は **CARTO Positron のラスタータイルを直接取得し、Canvas 2D で合成**して生成します。WebGL は使いません。

### なぜ WebGL をやめたか

以前は非表示（`visibility:hidden` / 画面外）の MapLibre WebGL キャンバスを `toDataURL()` で画像化していました。iOS Safari では、既定の `preserveDrawingBuffer:false` のオフスクリーン WebGL キャンバスがコンポジット後にクリアされ、`toDataURL()` が **例外なく全面透明の PNG** を返すことがあります。結果として地図だけが白紙になりました（オーバーレイは DOM なので正常表示）。ラスタータイル + Canvas 2D はこの不安定性を回避します（mint アニメーションが以前から採用している方式）。

## コンポーネント構成

### MapCaptureProvider (`MapCaptureContext.tsx`)

- 子の `StaticMap` 群にキャプチャ機能（`captureMap`）を提供。
- **キュー**: 地図単位で直列処理（同時実行 1）。CDN へのタイルリクエスト集中を避ける。地図 1 枚あたりのタイルは並列取得（概ね 6〜9 枚）。
- **遅延ジョブ**: enqueue ではキャプチャを開始せず、プロセッサがジョブを取り出した時点で開始（同時実行 1 を厳守）。
- **サブスクライバ方式のキャンセル**: 同一キーの重複要求は 1 ジョブを共有。各 `StaticMap` は自身の `AbortSignal` で個別にキャンセル可能。全サブスクライバが離脱したジョブは中止し、実行中なら dedup Map から即時削除してから abort（同一キーの即時再要求は新規ジョブになる）。
- **タイムアウト**: ジョブ全体に `JOB_TIMEOUT_MS`（約 8 秒）。期限切れで abort し、識別可能な `CaptureTimeoutError` で reject。結果はキャッシュしない。
- **キャッシュ**: 成功結果のみ 60 秒キャッシュ（最大 50 件、LRU）。全面透明・失敗・中止は成功扱いしない。
- **エラー分離**: 1 件の失敗は当該 `StaticMap` のみに reject（共有 `error` は撤廃。`MapCaptureContextValue.error` は `@deprecated` で常に `null`）。

### StaticMap (`StaticMap.tsx`)

- Props: `center [経度, 緯度]` / `zoom` / `aspectRatio` / `width` / `height?` / `bearing?` / `pitch?` / `onLoad?` / `onError?`。公開 API は従来どおり。
- `IntersectionObserver` による遅延ロード。
- 単一の判別共用体 state（`idle` / `loading` / `loaded` / `error`、各 `requestKey` 付き）で、A→B→A の座標往復でも過去の loaded/error が復活しない。
- `currentKey` と `state.requestKey` を突き合わせ、**現在キーの画像だけをマウント**。古い画像が一瞬表示されることはない。
- `<img>.onLoad` で decode 完了を確認してから Skeleton を外し、公開 `onLoad` を発火（データ URL 取得だけでは成功にしない）。decode 失敗は `onError` とエラー表示へ。
- DPR は `effectivePixelRatio()`（SSR 安全・最大 2）で 1 回だけ読み、キャプチャオプションに載せて Provider へ渡す。

### rasterCapture.ts（共有ユーティリティ）

- `captureRasterMap(options, cfg)`: 256 論理タイル slippy 方式でタイルを取得・合成。
- CARTO `@2x`（512 物理 px = 256 論理タイル）を **`Image`（`crossOrigin=anonymous`）で取得**（`fetch` は使わない: CSP `connect-src` に CARTO を追加しないため）。
- ズーム換算: MapLibre-GL ズームは 512px タイル基準のため、classic-256 ラスターでは `+1`（`MAPLIBRE_TO_RASTER_ZOOM_OFFSET`）。StaticMap 経路のみ Provider が適用。mint はオフセットなし。
- 厳格モード（StaticMap）: 出力矩形に重なる可視タイルが 1 枚でも失敗したら `MapCaptureError` で reject。加えて全面透明を alpha サンプリングで検出（背景色は単色でも alpha 255 なので誤検知しない）。
- 寛容モード（mint）: タイル欠損はグレー背景でフォールバック（reject しない）。ただし入力不正・Canvas/CORS・シリアライズ失敗は reject。
- 入力検証: 有限値、緯度 Mercator クランプ、経度 wrap、ラスターズーム整数 0〜20、`0 < pixelRatio <= 2`、キャンバス寸法ガード、`toDataURL()==='data:,'` 失敗、CORS taint `SecurityError`。非ゼロ `bearing`/`pitch` は `UnsupportedCaptureOptionError`。

### mint-animation/RasterMapCapture.tsx

`captureRasterMap` の薄いラッパー。`1024×1024` を論理 `512×512` + `pixelRatio 2` + オフセットなしに写像し、従来のタイル集合・描画座標・出力寸法を再現。

## 帰属表示（MapAttribution.tsx）

CARTO / OSM の利用規約に沿い、`© OpenStreetMap contributors © CARTO`（それぞれリンク）をページに 1 か所表示。Collection ではカードの `<Link>` の外（グリッド直後）、ItemDetail ではカード直後に配置（リンクのネストを避ける）。

> **注意（未確定）**: CARTO ベースマップの商用利用には Enterprise ライセンスが必要な可能性があります。利用区分と entitlement をプロダクトオーナーが確認するまでは merge/deploy ブロッカーです。

## ファイル構成

```
src/components/features/map/
├── context.ts              # 型定義と Context
├── utils.ts                # 定数・キー生成・DPR ヘルパー
├── rasterCapture.ts        # ラスタータイル取得・合成の共有ユーティリティ
├── MapCaptureContext.tsx   # Provider（キュー・キャッシュ・キャンセル）
├── StaticMap.tsx           # 表示コンポーネント
├── MapAttribution.tsx      # 帰属表示
├── useMapCapture.ts        # カスタムフック
├── index.ts                # エクスポート
└── README.md               # このファイル
```

## 動作確認

`pnpm --filter @geo-nft/frontend dev:ssl` で起動し、<https://localhost:3443> で確認します。
