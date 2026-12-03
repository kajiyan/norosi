import type React from 'react';

/**
 * Fusen コンポーネントのサイズバリアント
 */
export type FusenSize = 'small' | 'default';

/**
 * Fusen コンポーネントの Props 定義
 */
export interface FusenProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 表示するテキスト（最大54文字推奨） */
  text: string;

  /** コンポーネントのサイズ @default 'default' */
  size?: FusenSize;

  /** ページ切り替え間隔（ミリ秒）@default 3000 */
  interval?: number;

  /** ページID表示（例: "#0 / #999"。アイコンを含めてもよい）*/
  pageId?: React.ReactNode;

  /** フッター右端、分量（例: 9/54）の後ろに 16px あけて添えるもの（例: 詳細ページへのリンクを示す目のアイコン。縦位置は渡す側で文字に合わせる） */
  footerEnd?: React.ReactNode;

  /** 自動切り替えを有効化 @default true */
  autoScroll?: boolean;

  /** ページ変更時のコールバック */
  onPageChange?: (currentPage: number, totalPages: number) => void;

  /**
   * 親（リンクなど）が名前を持つ、見た目だけの付箋として描く。
   * ランドマーク・ラベル・ライブリージョンを付けず、支援技術からは隠す。
   * @default false
   */
  decorative?: boolean;
}
