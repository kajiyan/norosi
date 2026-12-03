/**
 * /privacy ページのテスト (Issue #156)
 *
 * ポリシー本文の「事実マーカー」を検証する。文言の全文一致ではなく、
 * ポリシーが約束する事実（永続性・削除不可・データ最小化・第三者提供先・
 * 保持期間・連絡先）が本文から消えていないことを守るための契約。
 * 文体調整でテストが割れないよう、意味を担う短いフレーズ単位でマッチする。
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import PrivacyPage, { metadata } from './page';

const renderPage = () => render(<PrivacyPage />);
const pageText = () => document.body.textContent ?? '';

describe('/privacy page (#156)', () => {
  describe('structure', () => {
    it('h1 は "Privacy Policy" 1つだけで、他の見出しはすべて h2（順序も h1 が先頭）', () => {
      const { container } = renderPage();
      const headings = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      expect(headings.length).toBeGreaterThan(5);
      expect(headings[0].tagName).toBe('H1');
      expect(headings[0]).toHaveTextContent('Privacy Policy');
      expect(headings.filter((h) => h.tagName === 'H1')).toHaveLength(1);
      expect(headings.slice(1).every((h) => h.tagName === 'H2')).toBe(true);
    });

    it('マップへ戻るリンク（Back to map → /）がある', () => {
      renderPage();
      const back = screen.getByRole('link', { name: 'Back to map' });
      expect(back).toHaveAttribute('href', '/');
    });

    it('ダイアログではない（role="dialog" を持たない通常のドキュメント）', () => {
      renderPage();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('blockchain permanence', () => {
    it('公開・永続 + 削除/バーン不可を明言する', () => {
      renderPage();
      expect(pageText()).toMatch(/recorded permanently on Polygon/);
      expect(pageText()).toMatch(/no delete or .burn. function/);
      expect(pageText()).toMatch(/cannot\s+be deleted|cannot change or\s+remove/);
    });

    it('現所有者 ≠ ミント者/その場に居た人 を明言する', () => {
      renderPage();
      expect(pageText()).toMatch(
        /current owner is not necessarily the person\s+who minted it or the person who was present at the recorded location/,
      );
    });

    it('公開の仮名的識別子（それ単体では人を特定しない）を明言する', () => {
      renderPage();
      expect(pageText()).toMatch(/public pseudonymous identifiers/);
      expect(pageText()).toMatch(/do not\s+necessarily identify a person on their own/);
    });
  });

  describe('collection facts', () => {
    it('署名付きサインインメッセージ（ウォレット所有確認）に触れる', () => {
      renderPage();
      expect(pageText()).toMatch(/signed\s+sign-in message/);
    });

    it('Beacon connections（ネットワーク表示のための接続記録）に触れる', () => {
      renderPage();
      expect(pageText()).toMatch(/Beacon connections/);
    });

    it('URL 内の座標はデバイス位置の読み取りではない、を区別する', () => {
      renderPage();
      expect(pageText()).toMatch(
        /Coordinates contained in a NOROSI\s+URL come from the URL itself/,
      );
    });

    it('一時ビーコン: 24時間で非表示 + 期限切れレコードは数日内に削除 + ウォレット未保存', () => {
      renderPage();
      expect(pageText()).toMatch(/expires within 24 hours/);
      expect(pageText()).toMatch(/removed\s+(automatically\s+)?within a few days/);
      expect(pageText()).toMatch(/No\s+wallet address is stored in the temporary beacon record/);
    });
  });

  describe('service providers', () => {
    it('Open-Meteo と GSI はサーバー経由（ブラウザ直ではない）と 90 日削除に触れる', () => {
      renderPage();
      expect(pageText()).toMatch(/Open-Meteo/);
      expect(pageText()).toMatch(/Geospatial Information Authority of Japan \(GSI\)/);
      expect(pageText()).toMatch(/our\s+servers — not your browser — contact/);
      expect(pageText()).toMatch(/deleted after 90 days/);
    });

    it('OpenSea への言及（公開識別子がリンクに含まれる）がある', () => {
      renderPage();
      expect(pageText()).toMatch(/OpenSea/);
    });

    it('販売しない宣言がある', () => {
      renderPage();
      expect(pageText()).toMatch(/don.t sell your personal data/);
    });
  });

  describe('analytics', () => {
    it('Google Analytics + 初回ページからの利用データ収集を明言する', () => {
      renderPage();
      expect(pageText()).toMatch(/Google Analytics/);
      expect(pageText()).toMatch(/from the first page you open/);
    });

    it('精密座標・ウォレット・オンチェーン識別子をアナリティクスへ送らない（最小化）', () => {
      renderPage();
      expect(pageText()).toMatch(
        /do not send your precise coordinates, wallet address, transaction hashes, token\s+IDs/,
      );
      // 除外理由はデータ最小化（秘密だからではない）
      expect(pageText()).toMatch(/public blockchain activity/);
    });

    it('IP 由来の近似位置（デバイス位置とは別物）に触れる', () => {
      renderPage();
      expect(pageText()).toMatch(/approximate location derived\s+from your IP address/);
    });

    it('クッキー・保持期間・ブラウザ設定・オプトアウトアドオンを提示する', () => {
      renderPage();
      expect(pageText()).toMatch(/_ga/);
      expect(pageText()).toMatch(/14 months/);
      expect(pageText()).toMatch(/about two years/);
      const optOut = screen.getByRole('link', { name: /Opt-out Browser Add-on/i });
      expect(optOut).toHaveAttribute('href', 'https://tools.google.com/dlpage/gaoptout');
    });

    it('広告に使わない + Google Ads リンク無しを明言する', () => {
      renderPage();
      expect(pageText()).toMatch(/do not use\s+analytics for advertising/);
      expect(pageText()).toMatch(/no Google Ads links/);
    });
  });

  describe('retention', () => {
    it('オンチェーン保持行に beacon connections を含む', () => {
      renderPage();
      expect(pageText()).toMatch(
        /Wallet address, coordinates, message, and beacon connections — permanent/,
      );
    });

    it('天気キャッシュ（約30分）と標高キャッシュ（約25mセル・約1ヶ月）に触れる', () => {
      renderPage();
      expect(pageText()).toMatch(/weather for up to about 30 minutes/);
      expect(pageText()).toMatch(/small map cell of roughly 25 meters/);
      expect(pageText()).toMatch(/about a month/);
    });

    it('サーバーログ約1ヶ月 + CDN/セキュリティのアクセスログは有効化していない', () => {
      renderPage();
      expect(pageText()).toMatch(/server application logs are kept for about one month/);
      expect(pageText()).toMatch(/do not enable\s+content-delivery or security access logging/);
    });
  });

  describe('camera / rights / contact', () => {
    it('カメラ・モーションはオンデバイス処理（送信しない）', () => {
      renderPage();
      expect(pageText()).toMatch(/used on your device/);
      expect(pageText()).toMatch(/not sent to NOROSI or any third party/);
    });

    it('提出前に永続/一時を提示 + オンチェーンは例外として消せない + 法定期間内に応答', () => {
      renderPage();
      expect(pageText()).toMatch(/tells you whether the beacon will be permanent/);
      expect(pageText()).toMatch(/we cannot\s+change or erase it, even at your request/);
      expect(pageText()).toMatch(/within the time required by applicable law/);
    });

    it('連絡先はメール（info@norosi.xyz）のみで、GitHub への言及が無い', () => {
      renderPage();
      const mailLinks = screen.getAllByRole('link', { name: 'info@norosi.xyz' });
      expect(mailLinks.length).toBeGreaterThanOrEqual(1);
      mailLinks.forEach((l) => expect(l).toHaveAttribute('href', 'mailto:info@norosi.xyz'));
      expect(pageText()).not.toMatch(/github/i);
    });
  });

  describe('release gate', () => {
    it('未確定プレースホルダー（PUBLICATION_DATE / VERIFIED_*）が残っていない', () => {
      renderPage();
      expect(pageText()).not.toMatch(/PUBLICATION_DATE|VERIFIED_[A-Z0-9_]+/);
    });

    it('metadata は中立（コンプライアンス断定をしない）', () => {
      expect(metadata.title).toBe('Privacy Policy');
      expect(metadata.description).toMatch(/NOROSI Privacy Policy/);
      expect(metadata.description).not.toMatch(/GDPR|APPI|compliant|compliance/i);
    });
  });
});
