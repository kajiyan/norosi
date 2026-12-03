/**
 * mintPrivacyDisclosure のテスト (Issue #312 / #156)
 *
 * privacy 開示文は修正対象そのものなので、確定リテラルとの完全一致をテスト契約にする
 * （定数の自己参照だと文言の入れ替え・誤りを検出できない）。
 * #156 で文言を実際の保存内容（recipient wallet address / token ID 内の座標 /
 * beacon connection / 24h 失効）に合わせて更新した。
 */
import { mintPrivacyDisclosure } from './mintPrivacyDisclosure';

describe('mintPrivacyDisclosure', () => {
  it('on-chain: mint で Polygon 永続保存の文言を返す', () => {
    expect(mintPrivacyDisclosure(true)).toBe(
      'When you mint, the recipient wallet address, coordinates encoded in the token ID, message, and any connection you create to another beacon are recorded permanently on the Polygon blockchain.',
    );
  });

  it('off-chain: 一時ビーコン（24h 失効）の文言を返す', () => {
    expect(mintPrivacyDisclosure(false)).toBe(
      'When you light a temporary beacon, NOROSI stores the coordinates, message, and any connection you create to another beacon off-chain. The beacon expires within 24 hours.',
    );
  });
});
