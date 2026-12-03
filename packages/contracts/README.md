# NOROSI Smart Contracts

地理座標ベースのNFT（GeoRelationalNFT）のスマートコントラクト実装です。

## 📋 目次

- [概要](#概要)
- [アーキテクチャ](#アーキテクチャ)
- [主要コントラクト](#主要コントラクト)
- [ライブラリ](#ライブラリ)
- [インターフェース](#インターフェース)
- [デプロイメント](#デプロイメント)
- [開発](#開発)

---

## 概要

このパッケージは、**NOROSI**ブランドの地理座標ベースNFTシステムを実装するスマートコントラクト群です。

### 主な機能

- 🗺️ **地理座標エンコーディング**: TokenIDに緯度・経度を埋め込み（ミリオンス単位）
- 🔗 **ERC-5521（Referable NFT）の参照関係**: 仕様の`IERC_5521`インターフェースを実装する。同一コントラクト内の親子の初期参照は親と子の双方に記録し、外部コントラクトのNFTへの参照は参照する側にだけ記録する。外部コントラクトからの被参照通知（仕様の`TargetContract`）は意図して実装しない
- 🎨 **オンチェーンSVG生成**: 9-12KBの動的SVGを完全オンチェーンで生成
- 📍 **4レベルH3ジオスパーシャルインデックス**: r6/r8/r10/r12の多解像度検索
- 🔐 **EIP-712署名ミント**: ガスレスミントのための構造化データ署名
- 💾 **ハイブリッドテキストストレージ**: 54バイト以下はインライン、55バイト以上はSSTORE2

### トークン標準

- **ERC-721**: 基本的なNFT機能
- **ERC-721 Enumerable**: トークン列挙サポート
- **ERC-5521**: 仕様の`IERC_5521`インターフェース（`setNode`・`referringOf`・`referredOf`・`createdTimestampOf`と`UpdateNode`イベント）を実装し、`supportsInterface(0x74342b55)`にtrueを返す。その中でNOROSIのルールを課す: 同一コントラクト内の親はミント時の1つで変更できず、ミント時の`UpdateNode`は新しいトークンの分だけを出す（親の変化は`ReferenceCreated`・`RefCountUpdated`で知らせる）。仕様のもう一方のインターフェース`TargetContract`（他のコントラクトが「あなたのトークンを参照した」と書き込む通知）は意図して実装せず、そのID `0x40997a20`にはfalseを返す。仕様の参照実装を相手にした相互運用テストは`test/ERC5521.interop.test.ts`
- **ERC-4906**: メタデータ更新イベント

---

## アーキテクチャ

### 依存関係図

```mermaid
graph TD
    %% Main Contract
    GeoNFT[GeoRelationalNFT.sol]

    %% SVG Generation
    Fumi[Fumi.sol]

    %% Libraries
    DateTime[DateTime.sol]
    NOROSIIcons[NOROSIIcons.sol]
    GeoMath[GeoMath.sol]
    GeoMetadata[GeoMetadata.sol]
    SSTORE2[SSTORE2.sol]
    SafeCall[SafeExternalCall.sol]

    %% Interfaces
    IFumi[IFumi.sol]
    IGeoMath[IGeoMath.sol]
    IGeoMetadata[IGeoMetadata.sol]
    IDateTime[IDateTime.sol]
    IERC5521[IERC5521.sol]
    IERC4906[IERC4906.sol]

    %% Dependencies
    GeoNFT -->|uses| IGeoMath
    GeoNFT -->|"renderer (swappable until locked)"| IGeoMetadata
    GeoNFT -->|uses| SSTORE2
    GeoNFT -->|uses| SafeCall
    GeoNFT -->|implements| IERC5521
    GeoNFT -->|implements| IERC4906

    Fumi -->|uses| IDateTime
    Fumi -->|uses| NOROSIIcons
    Fumi -->|implements| IFumi

    DateTime -->|implements| IDateTime
    GeoMath -->|implements| IGeoMath
    GeoMetadata -->|implements| IGeoMetadata
    GeoMetadata -->|uses| IFumi

    %% Deployment Order
    IFumi -.->|deployed| Fumi
    IGeoMath -.->|deployed| GeoMath
    IGeoMetadata -.->|deployed| GeoMetadata
    IDateTime -.->|deployed| DateTime

    DateTime -.->|address| Fumi
    NOROSIIcons -.->|address| Fumi
    Fumi -.->|address| GeoMetadata
    GeoMath -.->|address| GeoNFT
    GeoMetadata -.->|address| GeoNFT

    style GeoNFT fill:#e1f5ff,stroke:#0288d1,stroke-width:3px
    style Fumi fill:#fff9c4,stroke:#f57f17,stroke-width:2px
    style DateTime fill:#f3e5f5,stroke:#7b1fa2,stroke-width:1px
    style NOROSIIcons fill:#f3e5f5,stroke:#7b1fa2,stroke-width:1px
    style GeoMath fill:#f3e5f5,stroke:#7b1fa2,stroke-width:1px
    style GeoMetadata fill:#f3e5f5,stroke:#7b1fa2,stroke-width:1px
    style SSTORE2 fill:#e8f5e9,stroke:#388e3c,stroke-width:1px
    style SafeCall fill:#e8f5e9,stroke:#388e3c,stroke-width:1px
```

### ASCII版アーキテクチャ図

```
┌─────────────────────────────────────────────────────────────────┐
│                     GeoRelationalNFT.sol                        │
│                         (Main NFT)                              │
│                                                                 │
│  ・ERC-721 + Enumerable                                         │
│  ・ERC-5521 references (IERC_5521 interface)                    │
│  ・ERC-4906 (Metadata Update)                                   │
│  ・EIP-712 (Signed Minting)                                     │
└───────────┬──────────────┬────────────┬───────────┬────────────┘
            │              │            │           │
            ▼              ▼            ▼
    ┌───────────┐  ┌──────────┐  ┌─────────┐
    │GeoMetadata│  │ GeoMath  │  │ SSTORE2 │
    │(renderer) │  │(Distance)│  │ (Text)  │
    └─────┬─────┘  └──────────┘  └─────────┘
          │  tokenURI / contractURI を組み立てる（オーナーが差し替え可能、lockRenderer で固定）
          ▼
    ┌───────────┐
    │   Fumi    │
    │  (SVG)    │
    └──┬─────┬──┘
       ▼     ▼
┌──────────┐ ┌────────────┐
│ DateTime │ │NOROSIIcons │
│(Convert) │ │(Icon paths)│
└──────────┘ └────────────┘
```

### レイヤー構造

```
┌─────────────────────────────────────────┐
│    Layer 4: Application (Main NFT)      │  ← GeoRelationalNFT.sol
├─────────────────────────────────────────┤
│    Layer 3: Logic (Business Logic)      │  ← Fumi.sol, GeoMath.sol, GeoMetadata.sol
├─────────────────────────────────────────┤
│    Layer 2: Data (Resources)            │  ← NOROSIIcons.sol, DateTime.sol
├─────────────────────────────────────────┤
│    Layer 1: Utilities (Libraries)       │  ← SSTORE2.sol, SafeExternalCall.sol
└─────────────────────────────────────────┘
```

---

## 主要コントラクト

### 1. GeoRelationalNFT.sol

**役割**: メインのNFTコントラクト

**機能**:

- 地理座標（緯度・経度・標高）をTokenIDにエンコード
- ERC-5521（`IERC_5521`）によるトークン参照関係の管理。同一コントラクト内の親子の初期参照は双方に記録し、外部NFTへの参照は参照する側にだけ記録する。外部コントラクトからの被参照通知（`TargetContract`）は実装しない
- EIP-712署名を用いたガスレスミント
- ハイブリッドテキストストレージ（インライン/SSTORE2）
- 4レベルH3ジオスパーシャルインデックス（r6, r8, r10, r12）

**主要な状態変数**:

```solidity
// External Contracts
IGeoMath private immutable geoMath;   // 距離計算コントラクト（固定）
address public renderer;              // tokenURI / contractURI を作る IGeoMetadata（差し替え可能）
bool public rendererLocked;           // lockRenderer() 後は true。以後 renderer は変えられない

// Geographic Data
mapping(uint256 => string) private _h3r6;     // H3解像度6
mapping(uint256 => string) private _h3r8;     // H3解像度8
mapping(uint256 => string) private _h3r10;    // H3解像度10
mapping(uint256 => string) private _h3r12;    // H3解像度12

// Token Attributes
mapping(uint256 => int256) private _tokenElevations;      // 標高
mapping(uint256 => uint256) private _tokenColorIndexes;   // 色インデックス (0-255)
mapping(uint256 => uint256) private _tokenTrees;          // ツリータイプ
mapping(uint256 => uint256) private _tokenGenerations;    // 世代番号

// Reference System (ERC-5521 IERC_5521)
mapping(address => mapping(uint256 => address[])) private _referringKeys;
mapping(address => mapping(uint256 => mapping(address => uint256[]))) private _referringValues;
mapping(address => mapping(uint256 => address[])) private _referredKeys;
mapping(address => mapping(uint256 => mapping(address => uint256[]))) private _referredValues;

// Text Storage (Hybrid)
mapping(uint256 => string) private _texts;                // インライン (≤54 bytes)
mapping(uint256 => address) private _textPointers;        // SSTORE2 (≥55 bytes)
```

**TokenIDエンコーディング**:

```
tokenId = quadrant × 10^20 + |latitude| × 10^10 + |longitude|

Quadrant (象限):
  0: (+lat, +lon) - 北東
  1: (-lat, +lon) - 南東
  2: (+lat, -lon) - 北西
  3: (-lat, -lon) - 南西

例: 東京 (35.6789°, 139.7661°)
  → quadrant=0, lat=35678900, lon=139766100
  → tokenId = 0×10^20 + 35678900×10^10 + 139766100
```

**主要な関数**:

```solidity
// ミント
function mint(...) external onlyOwner whenNotPaused returns (uint256);
function mintWithChain(...) external onlyOwner whenNotPaused returns (uint256);

// 署名ミント (EIP-712)
function signedMint(..., bytes calldata signature) external whenNotPaused returns (uint256);
function signedMintWithChain(..., bytes calldata signature) external whenNotPaused returns (uint256);

// TokenIDエンコード/デコード
function encodeTokenId(int256 latitude, int256 longitude) public pure returns (uint256);
function decodeTokenId(uint256 tokenId) public view returns (DecodedTokenData memory);

// メタデータ
function tokenURI(uint256 tokenId) public view override returns (string memory);

// 参照 (ERC-5521 の IERC_5521)
function referredOf(address contractAddr, uint256 tokenId)
    external view returns (address[] memory, uint256[][] memory);
```

**継承チェーン**:

```
GeoRelationalNFT
├─ ERC721 (OpenZeppelin)
├─ ERC721Enumerable (OpenZeppelin)
├─ IERC5521 (ERC-5521 仕様の IERC_5521 と同一)
├─ IERC4906 (Custom)
├─ Ownable (OpenZeppelin)
├─ Pausable (OpenZeppelin)
└─ EIP712 (OpenZeppelin)
```

**コントラクトサイズ**: ~23 KB（24KB制限内 ✅）

---

### 2. Fumi.sol

**役割**: オンチェーンSVG生成

**名前の由来**: "煙"（ふみ）- 波のような動的なビジュアルを生成

**機能**:

- 完全オンチェーンでの9-12KB SVG生成
- サイン波アニメーション（2703バイトのLUTを使用）
- 日付・時刻表示（DateTime連携）
- NOROSI カスタムフォント埋め込み
- 色の視覚化（colorIndex: 0-13）
- 参照カウント・世代番号バッジ

**主要な定数**:

```solidity
uint256 internal constant TWO_PI_1e4 = 62832;    // ≈ 2π × 10^4
uint256 internal constant STEP_1e4   = 137_931;  // 13.7931 × 10^4

// 2703バイトのサインLUT（Look-Up Table）
bytes constant SINE_LUT = hex"0000010203050608...";
```

**コンストラクタ依存**:

```solidity
constructor(address _datetimeAddress, address _iconsAddress) {
  datetime = IDateTime(_datetimeAddress);
  icons = INOROSIIcons(_iconsAddress);
}
```

**主要な関数**:

```solidity
function tokenSVG(TokenSVGParams memory params) external view returns (string memory);
```

**ガス最適化手法**:

- ✅ 大きなバッファへの直接書き込み（`abi.encodePacked`の繰り返し回避）
- ✅ サインLUTによる三角関数計算の高速化
- ✅ フェード係数の事前計算と再利用
- ✅ スタック深度エラー回避のための関数分割

**コントラクトサイズ**: ~22 KB（ことばをマスに並べる処理とエスケープを含む）

---

## ライブラリ

### 3. GeoMath.sol

**役割**: 地理座標間の距離計算

**機能**:

- 2点間の距離をメートル単位で計算
- 大圏距離（Haversineの公式）。地球上のどの2点でも、浮動小数点で計算した値との差は1m以内。座標が違う2点は最低1m
- 球の半径は6,371,000m。アプリがリレーの範囲を判定する式（`haversineDistance`）と同じ
- 経度差は日付変更線で折り返す（179.9°E → 179.9°W は0.2°）
- 照合テスト: `test/libraries/GeoMath.test.ts`（乱数で作った地点の組、極、日付変更線、地球の裏側）

**主要な関数**:

```solidity
function calculateDistance(
  int256 lat1,
  int256 lon1,
  int256 lat2,
  int256 lon2
) external pure returns (uint256);
```

**計算式**:

```
a = sin²(Δφ/2)·cos²(Δλ/2) + cos²(σ/2)·sin²(Δλ/2)   （σ = φ1 + φ2。Δλ は 180° を超えたら 360° − Δλ）
b = cos²(Δφ/2)·cos²(Δλ/2) + sin²(σ/2)·sin²(Δλ/2)   （b = 1 − a を、引き算なしで求める）
距離 = 2 × 6,371,000m × （a ≤ b なら asin √a、そうでなければ π/2 − asin √b）
```

**コントラクトサイズ**: ~2 KB

---

### 4. GeoMetadata.sol

**役割**: メタデータのフォーマット処理

**機能**:

- 座標文字列のフォーマット（適切な小数点表示）
- 標高の地形分類（海面下、平地、山岳など）
- 距離のkm変換と小数点表示
- 属性配列の生成
- このトークン自身の煙の波の数（Waves。Fumiに問い合わせる）と天気の名前（Weather）の属性。レア度の格付けはしない

**主要な関数**:

```solidity
function formatMetadata(
  uint256 tokenId,
  DecodedTokenData memory data,
  string memory h3r6,
  string memory h3r8,
  string memory h3r10,
  string memory h3r12,
  uint256 totalDistance,
  uint256 refCount,
  uint256 timestamp
) external pure returns (MetadataResult memory);
```

**返り値**:

```solidity
struct MetadataResult {
  string name; // "NOROSI #123"
  string description; // 説明文
  string latitudeStr; // "35.6789°N"
  string longitudeStr; // "139.7661°E"
  string elevationStr; // "10m (平地)"
  string distanceStr; // "123.45 km"
  string attributes; // JSON属性配列
}
```

**コントラクトサイズ**: ~8 KB

---

### 5. NOROSIIcons.sol

**役割**: 天気アイコンの輪郭を SVG のパスデータとして提供する

**なぜフォントではないのか（Issue #426）**: V1 は天気アイコンを、SVG に埋め込んだ WOFF2 フォント（`NOROSIFont`）の 1 文字として描いていた。手で貼った base64 が 2 文字ずれていてブラウザが読み込めず、V1 ではアイコンが表示されない。V2 は同じ輪郭を `<path>` で描くので、表示する側がフォントを読み込む必要がない（OpenSea のように SVG を PNG に変換する場合も同じ）。

**機能**:

- `iconPath(colorIndex)`: colorIndex 0〜12 のパスデータ（`d` 属性）を返す。13（天気の記録なし）はアイコンなしで `""`。画像はほかの天気と同じに描かれ、アイコンだけが出ない
- 座標はフォントの単位（1000 / em、y は上向き）の整数。Fumi 側が `transform="matrix(.02 0 0 -.02 152 38)"` で 20px に縮小して配置する

**生成物（手で編集しない）**:

```bash
cd packages/contracts && pnpm generate:icons   # fonts/Norosi-Regular.otf → contracts/libraries/NOROSIIcons.sol
```

`test/libraries/NOROSIIcons.test.ts` が、フォントから作り直したパスと、チェックイン済みのファイル・配備したコントラクトの返り値を照合する。

**コントラクトサイズ**: ~17.9 KB

---

### 6. DateTime.sol

**役割**: Unixタイムスタンプから日付への変換

**機能**:

- Rata Dieアルゴリズムによる高速な日付計算
- 年・月・日の抽出

**主要な関数**:

```solidity
function timestampToDate(
  uint256 timestamp
) internal pure returns (uint256 year, uint256 month, uint256 day);
```

**使用例**:

```solidity
(uint256 year, uint256 month, uint256 day) = DateTime.timestampToDate(1698765432);
// → (2023, 10, 31)
```

**コントラクトサイズ**: ~1 KB

---

### 7. SSTORE2.sol

**役割**: ガス効率的な不変データストレージ

**機能**:

- コントラクトバイトコードを利用した大きなデータの保存
- 55バイト以上のテキストに使用（インラインより効率的）

**主要な関数**:

```solidity
library SSTORE2 {
  function write(bytes memory data) internal returns (address pointer);
  function read(address pointer) internal view returns (bytes memory);
}
```

**動作原理**:

```
1. データをCREATE opcodeで新規コントラクトとしてデプロイ
2. コントラクトアドレスをポインタとして保存
3. 読み取り時はEXTCODECOPYでバイトコードを取得
```

**ガス効率**:

- 54バイト以下: インラインストレージが効率的
- 55バイト以上: SSTORE2が効率的（保存時コスト高、読み取り時安価）

**コントラクトサイズ**: ~0.5 KB

---

### 8. SafeExternalCall.sol

**役割**: 安全な外部コントラクト呼び出し

**機能**:

- 外部コントラクトへの静的呼び出しのラッパー
- エラーハンドリングの統一化
- ガス上限の設定

**主要な関数**:

```solidity
library SafeExternalCall {
  function safeStaticCall(
    address target,
    bytes memory data
  ) internal view returns (bool success, bytes memory returnData);
}
```

**使用例**:

```solidity
(bool success, bytes memory data) =
    targetContract.safeStaticCall(abi.encodeWithSignature("getData()"));
```

**コントラクトサイズ**: <0.5 KB

---

## インターフェース

### IFumi.sol

Fumi.sol のインターフェース定義。

```solidity
interface IFumi {
  struct TokenSVGParams {
    uint256 tokenId;
    string text;
    uint256 colorIndex;
    uint256 refCount;
    uint256 timestamp;
    uint256 generation;
    uint256 treeIndex;
  }

  function tokenSVG(TokenSVGParams memory params) external view returns (string memory);
}
```

---

### IGeoMath.sol

GeoMath.sol のインターフェース定義。

```solidity
interface IGeoMath {
  function calculateDistance(
    int256 lat1,
    int256 lon1,
    int256 lat2,
    int256 lon2
  ) external pure returns (uint256);
}
```

---

### IGeoMetadata.sol

GeoMetadata.sol のインターフェース定義。

```solidity
interface IGeoMetadata {
    struct DecodedTokenData { ... }
    struct MetadataResult { ... }

    function formatMetadata(...)
        external pure returns (MetadataResult memory);
}
```

---

### IDateTime.sol

DateTime.sol のインターフェース定義。

```solidity
interface IDateTime {
  function timestampToDate(
    uint256 timestamp
  ) external pure returns (uint256 year, uint256 month, uint256 day);
}
```

---

### IERC5521.sol

ERC-5521 (Referable NFT) 仕様の`IERC_5521`と同一のインターフェース（関数5つとイベント1つ。何も足さない）。そのため`type(IERC5521).interfaceId`は仕様のERC-165 ID `0x74342b55`になる（`test/interfaces/IERC5521.test.ts`で固定）。`setNodeReferring`・`setNodeReferred`はGeoRelationalNFT独自の公開関数で、このインターフェースには含めない。仕様の`TargetContract`の`setNodeReferredExternal(address,uint256,uint256[])`は、GeoRelationalNFTでは常にrevertする。

```solidity
interface IERC5521 is IERC165 {
  event UpdateNode(
    uint256 indexed tokenId,
    address indexed owner,
    address[] _address_referringList,
    uint256[][] _tokenIds_referringList,
    address[] _address_referredList,
    uint256[][] _tokenIds_referredList
  );

  function setNode(
    uint256 tokenId,
    address[] memory addresses,
    uint256[][] memory tokenIds
  ) external;
  function referringOf(
    address _address,
    uint256 tokenId
  ) external view returns (address[] memory, uint256[][] memory);
  function referredOf(
    address _address,
    uint256 tokenId
  ) external view returns (address[] memory, uint256[][] memory);
  function createdTimestampOf(address _address, uint256 tokenId) external view returns (uint256);
  function supportsInterface(bytes4 interfaceId) external view returns (bool);
}
```

---

### IERC4906.sol

ERC-4906 (Metadata Update) の標準インターフェース。

```solidity
interface IERC4906 {
  event MetadataUpdate(uint256 _tokenId);
  event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId);
}
```

---

## デプロイメント

### デプロイ順序

コントラクト間の依存関係により、以下の順序でデプロイする必要があります：

```
1. DateTime.sol          (依存なし)
2. GeoMath.sol          (依存なし)
3. NOROSIIcons.sol      (依存なし)
   ↓
4. Fumi.sol             (DateTime, NOROSIIcons のアドレスが必要)
   ↓
5. GeoMetadata.sol      (Fumi のアドレスが必要。tokenURI / contractURI を作る renderer)
   ↓
6. GeoRelationalNFT.sol (GeoMath, GeoMetadata のアドレスが必要)
```

### デプロイスクリプト

`scripts/deploy.ts` を使用します：

```bash
# Amoy テストネットにデプロイ
npx hardhat run scripts/deploy.ts --network amoy
```

Polygon Mainnet は [DEPLOYMENT.md](./DEPLOYMENT.md)（Ledger 署名、owner 鍵を `.env` に置かない）の手順で行います。

### 現在のデプロイ

どちらもこのパッケージのコード（V2）。

- **Polygon Mainnet V2**（2026-11-20〜、本番）: [deployments/deployment-polygon-latest.json](./deployments/deployment-polygon-latest.json)。1つ前のV1（2026-06-08〜11-20、停止済み。490枚をV2に発行し直した）は [deployments/deployment-polygon-v1.json](./deployments/deployment-polygon-v1.json)
- **Amoy V5.0**（2026-11-12〜、テストネット）: [deployments/deployment-amoy-latest.json](./deployments/deployment-amoy-latest.json)

アドレスの一覧はルートの [README.md](../../README.md#-deployed-contracts) と [CLAUDE.md](../../CLAUDE.md) にあります。

---

## 開発

### コンパイル

```bash
pnpm compile
```

**設定** (`hardhat.config.ts`):

- Solidity: 0.8.24
- Optimizer: 有効（200 runs）
- EVM Target: shanghai
- viaIR: true（コントラクトサイズ最適化）

### テスト

```bash
# すべてのテストを実行
pnpm test

# カバレッジレポート
pnpm test:coverage

# 特定のテストのみ実行
pnpm test -- --grep "should mint with H3 parameters"
```

**テスト状況**: `pnpm test` で全テストを実行（正確な件数は実行結果を参照）

### ガスレポート

```bash
REPORT_GAS=true pnpm test
```

### コントラクトサイズチェック

```bash
node check-size.js
```

---

## ディレクトリ構造

```
packages/contracts/
├── contracts/
│   ├── GeoRelationalNFT.sol          # メインNFT
│   ├── Fumi.sol                      # SVG生成
│   ├── interfaces/
│   │   ├── IFumi.sol
│   │   ├── IGeoMath.sol
│   │   ├── IGeoMetadata.sol
│   │   ├── IDateTime.sol
│   │   ├── IERC5521.sol
│   │   └── IERC4906.sol
│   └── libraries/
│       ├── DateTime.sol              # 日時変換
│       ├── NOROSIIcons.sol           # 天気アイコンのパス（生成物）
│       ├── GeoMath.sol               # 距離計算
│       ├── GeoMetadata.sol           # メタデータフォーマット
│       ├── SSTORE2.sol               # ストレージ最適化
│       └── SafeExternalCall.sol      # 安全な外部呼び出し
├── scripts/
│   ├── deploy.ts                     # デプロイスクリプト
│   ├── generate-svg-by-colorindex.ts # SVGサンプル生成
│   └── mint-test-nfts.ts             # テストNFTミント
├── test/
│   ├── Fumi.test.ts                  # Fumi テスト (51 tests)
│   ├── Renderer.test.ts              # renderer の差し替え・固定、XML 検査
│   └── libraries/NOROSIIcons.test.ts # アイコンのパスをフォントと照合
├── deployments/                      # デプロイ記録
├── artifacts/                        # コンパイル成果物（gitignore）
├── cache/                            # Hardhat キャッシュ（gitignore）
├── typechain-types/                  # TypeScript 型定義（gitignore）
├── check-size.js                     # コントラクトサイズチェック
├── hardhat.config.ts                 # Hardhat設定
└── README.md                         # このファイル
```

---

## ガス最適化技術

このプロジェクトで採用している主要なガス最適化手法：

### 1. Via IR コンパイル

```typescript
// hardhat.config.ts
viaIR: true; // Yul中間表現を使用した最適化
```

### 2. モジュラーアーキテクチャ

- GeoMath, GeoMetadata を分離してメインコントラクトサイズを削減
- immutable 変数で外部コントラクト参照（SLOAD コスト削減）

### 3. ハイブリッドストレージ

```solidity
// 54バイト以下: インライン
mapping(uint256 => string) private _texts;

// 55バイト以上: SSTORE2
mapping(uint256 => address) private _textPointers;
```

### 4. シンプルな10進数エンコーディング

```solidity
// ビットパッキングの代わりに10進数演算（ガス効率向上）
tokenId = quadrant × 10^20 + |latitude| × 10^10 + |longitude|
```

### 5. LUT (Look-Up Table)

```solidity
// Fumi.sol: サイン関数の事前計算値（2703バイト）
bytes constant SINE_LUT = hex"0000010203...";
```

### 6. 直接バッファ書き込み

```solidity
// abi.encodePacked の繰り返しを避ける
bytes memory buffer = new bytes(12000);
// ... 直接書き込み ...
```

---

## 参考資料

### ERCとEIP

- [ERC-721: Non-Fungible Token Standard](https://eips.ethereum.org/EIPS/eip-721)
- [ERC-5521: Referable NFT](https://eips.ethereum.org/EIPS/eip-5521)
- [ERC-4906: Metadata Update Extension](https://eips.ethereum.org/EIPS/eip-4906)
- [EIP-712: Typed Structured Data Hashing](https://eips.ethereum.org/EIPS/eip-712)

### H3 Geospatial Indexing

- [H3: Uber's Hexagonal Hierarchical Spatial Index](https://h3geo.org/)

### ブランド

- **名前**: NOROSI
- **ドメイン**: https://norosi.xyz
- **シンボル**: NOROSI

---

## ライセンス

MIT License

---

**Last Updated**: 2025年10月30日
**Solidity Version**: 0.8.24
**OpenZeppelin**: v5.0.1
