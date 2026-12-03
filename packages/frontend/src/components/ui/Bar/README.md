# Bar Component

画面下に浮かぶピル型のボトムナビゲーション（Figma `NOROSI` › Bar-Small, node `222204:5269`。旧 Bar は `220983:7442`）。

- 362×44 のピル（1px stone-600 枠、白地）に、外周から 5px 内側の破線を `before:` 疑似要素1つで描く。
  Figma のスペーサー＋破線ボックスの入れ子構造は再現せず、見た目だけを合わせている。
- 中央の 56px 円ボタン（`BarCenterButton`）はピルから上下 6px はみ出す。
  押すと一時投稿（オフチェーン）になるときは白地＋外周 2px の破線（SVG、線 6・間隔 3）、NFT を
  ミントするときは stone-600 地に反転する（`onChain`）。判定は `utils/signalId.ts` の `mintsOnChain` で、
  NewMintModal の送信分岐と同じ。未接続なら常に白、接続中でも範囲内の一時投稿をリレーするときは白。
- 中央アイコン `SmokeRiseIcon` の波線は下から上へ無限に流れる（`animate-smoke-rise`、
  `app/globals.css` の `@theme`）。`prefers-reduced-motion` では静止する。
- 外側の `<nav>` は `pointer-events-none` なので、ピルの周りのタップは地図に届く。

## 構成

```tsx
import Link from 'next/link';
import { Bar, BarItem, BarCenterButton } from '@/components/ui/Bar';
import { HomeIcon, UserIcon } from '@/components/ui/Icons';
import { mintsOnChain } from '@/utils/signalId';

// isConnected は wagmi の useAccount()（NewMintModal と同じ値）
<Bar>
  <BarItem icon={<HomeIcon size={24} />} label="Home" isActive={isHome} asChild>
    <Link href="/" />
  </BarItem>
  <BarCenterButton
    onChain={mintsOnChain(isConnected, selectedToken?.id, isInRange)}
    label="Light"
    onClick={openMint}
  />
  <BarItem icon={<UserIcon size={24} />} label="Connect wallet" onClick={openConnectModal} />
</Bar>;
```

| 部品              | 役割                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| `Bar`             | `<nav data-main-bar>`（aria-label は翻訳される）とピル本体                                          |
| `BarItem`         | 左右のアイコンボタン。`isActive` でアイコン背後に 48×28 の stone カプセルを塗り、アイコンを白にする |
| `BarCenterButton` | 中央のミントボタン。`label`（Light / Mint / Relay）がアクセシブルネームで唯一の状態表示             |

## 守ること

- **アクセシブルネームを変えない。** `e2e/gps-permission.spec.ts` は nav 内の button「Light」を探す。
- **Home / My Collection は `asChild` + `<Link>`（実体は `<a href>`）のまま。** 実体がリンクで
  あることにキーボード操作・中クリックが依存する（`/ar` からの遷移も含め、すべてクライアント遷移）。
- **高さの約束は `constants/layout.ts`。** Bar が占める高さは `LAYOUT.BAR_HEIGHT`（66 = 下余白 16 +
  ピル 44 + 円のはみ出し 6）。スクロールするページは `getLayoutPadding()`、地図のように Bar の
  背後まで広げる画面は `getLayoutPadding({ underBar: true })` と `getBarClearance()` を使う。
