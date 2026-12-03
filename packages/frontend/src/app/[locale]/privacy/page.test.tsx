/**
 * /privacy ページのテスト (Issue #156)
 *
 * ポリシー本文の「事実マーカー」を検証する。文言の全文一致ではなく、
 * ポリシーが約束する事実（永続性・削除不可・データ最小化・第三者提供先・
 * 保持期間・連絡先）が本文から消えていないことを守るための契約。
 * 文体調整でテストが割れないよう、意味を担う短いフレーズ単位でマッチする。
 */
import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { render, screen, within } from '@testing-library/react';
import { clientMessages } from '@/i18n/messages';
import PrivacyPage, { generateMetadata } from './page';

// What Next returns on /privacy (next-intl strips a /ja prefix the same way).
jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  usePathname: () => '/privacy',
}));

const renderPage = () => render(<PrivacyPage />);
const pageText = () => document.body.textContent ?? '';

/** The same page under /ja (jest.setup renders everything else in English). */
const renderJa = () =>
  render(<PrivacyPage />, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
        {children}
      </NextIntlClientProvider>
    ),
  });

/** Policy links (href + target), without the locale-dependent language switch. */
const policyLinks = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('a:not([hreflang])'), (a) => [
    a.getAttribute('href'),
    a.getAttribute('target'),
  ]);

/** Latin-script words the Japanese policy may contain: proper nouns and technical names. */
const LATIN_IN_JA = new Set([
  'English', // the language switch on the date line: each language is named in itself
  'NOROSI',
  'norosi.xyz',
  'info@norosi.xyz',
  'NFT',
  'ID',
  'IP',
  'URL',
  'AR',
  'm', // 約25m
  'EU', // EU・EEA・英国では GA を動かさない
  'EEA',
  'Polygon',
  'RPC',
  'Open-Meteo',
  'OpenFreeMap',
  'CARTO',
  'OpenSea',
  'Amazon',
  'Web',
  'Services',
  'Upstash',
  'Google',
  'Analytics',
  'Ads',
  'Cookie',
  '_ga',

  'HTTPS',
  // Provider names and countries (外部サービス事業者 / ブラウザから外部に送信される情報)
  'Japan',
  'G.K.',
  'Inc.',
  'LLC',
  'GmbH',
  'OpenMeteo',
  'Alchemy',
  'Insights',
  'Hyperknot',
  'Software',
  'Kft.',
  'CartoDB',
  'The',
  'Graph',
  'Foundation',
  'WalletConnect',
  'Reown',
  'MetaMask',
  'Consensys',
  'Coinbase',
  'Base',
  'Account',
  'Bermuda',
  'Technologies',
  'Limited',
  'Wallet',
  'API',
  'QR',
]);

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

    it('ダイアログではない（role="dialog" を持たない通常のドキュメント）', () => {
      renderPage();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('タイトルの下、最終更新日の行に言語の切り替えがあり、日本語版へリンクする', () => {
      renderPage();
      const nav = screen.getByRole('navigation', { name: 'Language' });
      expect(nav.parentElement).toHaveTextContent('Last updated: October 14, 2026');
      expect(
        screen.getByRole('heading', { level: 1 }).compareDocumentPosition(nav) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(within(nav).getByText('English')).toHaveAttribute('aria-current', 'true');
      const ja = within(nav).getByRole('link', { name: '日本語' });
      expect(ja).toHaveAttribute('href', '/privacy');
      expect(ja).toHaveAttribute('lang', 'ja');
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
      expect(pageText()).toMatch(/stops appearing within 24 hours/);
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

    it('サーバー側の事業者: 法人名・所在国・保存場所（AWS Japan / Upstash 東京 / Alchemy / メール）', () => {
      renderPage();
      const text = pageText();
      expect(text).toMatch(/Amazon Web Services Japan G\.K\., Japan/);
      expect(text).toMatch(/Upstash, Inc\., United States/);
      expect(text).toMatch(
        /IP addresses and wallet addresses are converted into hash values\s+using a secret key, and the counts are kept for each value/,
      );
      expect(text).toMatch(/The database is in the Tokyo region/);
      expect(text).toMatch(/Alchemy Insights, Inc\., United States/);
      expect(text).toMatch(/SAKURA internet Inc\. \(Japan\)/);
      expect(text).toMatch(/received and stored on SAKURA internet.s mail\s+servers/);
    });

    it('Upstash: 期間は「保存期間」の1か所だけ、DPA は条件の公表先として示す', () => {
      renderPage();
      expect(pageText().match(/five minutes to one hour/g)).toHaveLength(1);
      expect(pageText()).not.toMatch(/5 minutes to 1 hour/);
      expect(screen.getByRole('link', { name: 'data processing agreement' })).toHaveAttribute(
        'href',
        'https://upstash.com/trust/dpa.pdf',
      );
    });
  });

  describe('browser transmissions (外部送信)', () => {
    const section = () =>
      screen
        .getByRole('heading', { name: 'Information your browser sends to third parties' })
        .closest('section') as HTMLElement;

    it('送信先ごとに、事業者の名称と所在国を示す', () => {
      renderPage();
      const text = section().textContent ?? '';
      for (const recipient of [
        'Google LLC (United States)',
        'Hyperknot Software Kft. (Hungary)',
        'CartoDB Inc. (United States)',
        'The Graph Foundation (Cayman Islands)',
        'Alchemy Insights, Inc. (United States)',
        'Reown, Inc. (United States)',
        'Consensys Software Inc. (United States)',
        'Coinbase Bermuda Technologies Limited (Bermuda)',
      ]) {
        expect(text).toContain(recipient);
      }
    });

    it('どの送信にも、送信先・タイミング・情報・双方の利用目的がある', () => {
      renderPage();
      const text = section().textContent ?? '';
      for (const label of [
        /Recipient: /g,
        /When: /g,
        /What: /g,
        /Our purpose: /g,
        /Recipient.s purpose: /g,
      ]) {
        expect(text.match(label)).toHaveLength(8);
      }
    });

    it('The Graph: 地図の区画（約9m）・ウォレットアドレスが照会に入り、インデクサーが開示しうる', () => {
      renderPage();
      expect(pageText()).toMatch(/hexagons about 9 meters on a side/);
      expect(pageText()).toMatch(/indexers may disclose this information to anyone at any time/);
    });

    it('一覧へのリンク（要点・キャンセルの説明から）と、キャンセルしても Alchemy には送信済みになる説明', () => {
      const { container } = renderPage();
      expect(container.querySelector('section#browser-transmissions')).not.toBeNull();
      expect(container.querySelectorAll('a[href="#browser-transmissions"]')).toHaveLength(2);
      expect(pageText()).toMatch(
        /You can cancel before the beacon is finalized; for a permanent beacon, however, the check that runs before you approve in your wallet sends the mint.s contents to Alchemy/,
      );
    });

    it('Alchemy: ミント前の確認でミントの内容を送り、キャンセルしても送信済みになる', () => {
      renderPage();
      expect(pageText()).toMatch(/sent even if you then cancel the mint/);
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

    it('GA: データ共有の設定はすべてオフで、Google シグナルも使わない', () => {
      renderPage();
      expect(pageText()).toMatch(/data-sharing settings are turned off/);
      expect(pageText()).toMatch(/don.t use Google signals/);
      // Google の利用は Google の説明として示し、「それだけに使う」と断定しない
      expect(pageText()).toMatch(
        /Google states that it uses NOROSI.s analytics data to provide and maintain the Analytics service/,
      );
      expect(pageText()).not.toMatch(/analytics data only to provide/);
    });

    it('GA: EU・EEA・英国からのアクセスでは計測しない（GTM の consentGate と対応）', () => {
      renderPage();
      expect(pageText()).toMatch(
        /We do not run Google Analytics for visits from the European Union \(EU\), the European Economic Area \(EEA\), or the United Kingdom: nothing is measured and no analytics cookies are set\./,
      );
      // GTM は全地域で読み込み、対象地域で止めるのは GA の計測だけ
      expect(pageText()).toMatch(
        /Google Tag Manager loads in every region; Google Analytics does not measure visits from the EU, the EEA, or the UK/,
      );
      expect(pageText()).toMatch(
        /when Google Tag Manager loads, your IP address, browser and other request information, and NOROSI.s domain as the referrer/,
      );
      expect(pageText()).not.toMatch(/\(except for visits from the EU/);
    });
  });

  describe('retention', () => {
    it('GA の保持期間: ユーザー単位は操作のたびに延長・毎月削除・集計済みレポートは対象外', () => {
      renderPage();
      expect(pageText()).toMatch(/restarts each time the same browser is active again/);
      expect(pageText()).toMatch(/does not apply to aggregated standard reports/);
    });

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
    it('安全管理措置: 外的環境の把握（所在国と保存場所、各国の制度）', () => {
      renderPage();
      expect(pageText()).toMatch(
        /we understand the personal-information protection system of the United States, where they are located, from the Personal Information Protection Commission.s published information \(understanding the external environment\)/,
      );
      // 運営に利用するサービスとして示し、一律に「個人データを預ける」とは断定しない
      expect(pageText()).toMatch(/We use the external services that run NOROSI/);
      expect(pageText()).not.toMatch(/entrust personal data/);
      expect(pageText()).toMatch(/confirmed that the data is stored in the Tokyo region/);
      expect(screen.getByRole('link', { name: 'overview of foreign laws' })).toHaveAttribute(
        'href',
        'https://www.ppc.go.jp/enforcement/infoprovision/laws/',
      );
    });

    it('カメラ・モーションはオンデバイス処理（送信しない）', () => {
      renderPage();
      expect(pageText()).toMatch(/used on your device/);
      expect(pageText()).toMatch(/not sent to NOROSI or any third party/);
    });

    it('提出前に永続/一時を提示 + 請求できる権利 + オンチェーン原本の制約と管理下の情報への対応を分ける', () => {
      renderPage();
      expect(pageText()).toMatch(/tells you whether the beacon will be permanent/);
      expect(pageText()).toMatch(
        /disclose it \(including records of providing it to third parties\), to correct, add to, or\s+delete it, to stop using or erase it, and to stop providing it to third parties/,
      );
      expect(pageText()).toMatch(/within the time required by applicable law/);
      expect(pageText()).toMatch(
        /We cannot change or delete the records on the blockchain themselves\./,
      );
      expect(pageText()).toMatch(
        /consider, in accordance with applicable law, how to handle the\s+information under our control, and let you know the outcome/,
      );
      expect(pageText()).not.toMatch(/On-chain data is the exception/);
    });

    it('請求の手続き: 受付・本人確認・回答方法・手数料・氏名と住所・苦情窓口・安全管理措置', () => {
      renderPage();
      expect(screen.getByRole('heading', { name: 'How to make a request' })).toBeInTheDocument();
      expect(pageText()).toMatch(/sign a message with that wallet/);
      expect(pageText()).toMatch(/By email, as a rule\./);
      expect(pageText()).toMatch(/There is no fee\./);
      expect(pageText()).toMatch(
        /Operator’s name and addressWe will tell you without delay if you ask\./,
      );
      expect(pageText()).toMatch(
        /Complaints and questions about how we handle personal information/,
      );
      expect(pageText()).toMatch(/Connections to NOROSI are encrypted with HTTPS\./);
    });

    it('研究利用: 個人を識別できない集計データだけ・論文の発表後10年保存・個人単位は事前同意', () => {
      renderPage();
      expect(pageText()).toMatch(
        /after aggregating them into statistics that do not identify anyone\./,
      );
      expect(pageText()).toMatch(/for ten\s+years after the paper is published\./);
      expect(pageText()).toMatch(/we will ask for that person’s consent first\./);
    });

    it('連絡先はメール（info@norosi.xyz）のみで、GitHub への言及が無い', () => {
      renderPage();
      const mailLinks = screen.getAllByRole('link', { name: 'info@norosi.xyz' });
      expect(mailLinks.length).toBeGreaterThanOrEqual(1);
      mailLinks.forEach((l) => expect(l).toHaveAttribute('href', 'mailto:info@norosi.xyz'));
      expect(pageText()).not.toMatch(/github/i);
    });
  });

  describe('language and browser storage (#50)', () => {
    it('最終更新日', () => {
      renderPage();
      expect(pageText()).toMatch(/Last updated: October 14, 2026/);
    });

    it('言語 Cookie: 言語を選んだときだけ・日本語か英語の記憶だけ・1年・表示言語のためだけ', () => {
      renderPage();
      expect(pageText()).toMatch(
        /If you choose a language with the language switcher, NOROSI also sets a cookie that remembers that choice \(Japanese or English\); it lasts one year and is used only to decide which language to show\./,
      );
    });

    it('Cookie の無い訪問ではブラウザの言語設定（Accept-Language）で選び、保存しない', () => {
      renderPage();
      expect(pageText()).toMatch(
        /NOROSI reads your browser.s language setting to choose between Japanese and English; this setting is not stored/,
      );
    });

    it('ブラウザ保存: norosi-info-seen（localStorage）と、言語切り替え後の一度限りの sessionStorage フラグ', () => {
      renderPage();
      expect(pageText()).toMatch(
        /A record that the Information dialog has been shown once and, right after you switch languages, that it should reopen: to decide whether to open the dialog automatically\. It contains no personal data/,
      );
      expect(pageText()).toMatch(/You can clear all of this in your browser settings\./);
    });

    it('日本語版と英語版が異なる場合は日本語版が優先する', () => {
      renderPage();
      expect(screen.getByRole('heading', { name: 'Language versions' })).toBeInTheDocument();
      expect(pageText()).toMatch(
        /If the Japanese and English versions differ, the Japanese version prevails\./,
      );
    });
  });

  describe('release gate', () => {
    it('未確定プレースホルダー（PUBLICATION_DATE / VERIFIED_*）が残っていない', () => {
      renderPage();
      expect(pageText()).not.toMatch(/PUBLICATION_DATE|VERIFIED_[A-Z0-9_]+/);
    });

    it('metadata は中立（コンプライアンス断定をしない）', async () => {
      const parent = Promise.resolve({ openGraph: null }) as never; // only openGraph is read
      const metadataFor = (locale: string) =>
        generateMetadata({ params: Promise.resolve({ locale }) }, parent);
      const metadata = await metadataFor('en');
      expect(metadata.title).toBe('Privacy Policy');
      expect(metadata.description).toMatch(/NOROSI Privacy Policy/);
      for (const { description } of [metadata, await metadataFor('ja')]) {
        expect(description).not.toMatch(/GDPR|APPI|compliant|compliance/i);
      }
    });
  });
});

describe('/privacy（日本語版）', () => {
  it('h1 は「プライバシーポリシー」で、英語版の全セクションに対応する h2 がある', () => {
    const enSections = renderPage().container.querySelectorAll('h2').length;
    const { container } = renderJa();
    const headings = Array.from(container.querySelectorAll('h1, h2'), (h) => h.textContent);
    expect(headings).toEqual([
      'プライバシーポリシー',
      'プライバシーの要点',
      'ブロックチェーン上のデータと永続性',
      '取得する情報と利用目的',
      '消えるのろし',
      '外部サービス事業者',
      'ブラウザから外部に送信される情報',
      'Cookieとアクセス解析',
      'ブラウザに保存される情報',
      '保存期間',
      'カメラとモーションセンサー',
      '利用者の選択と権利',
      '開示などの請求の手続き',
      '日本語版と英語版',
      'お問い合わせ',
    ]);
    expect(headings).toHaveLength(enSections + 1);
  });

  it('Upstash には秘密鍵付きハッシュ値ごとのリクエスト数を記録すると開示する', () => {
    const { container } = renderJa();
    expect(container).toHaveTextContent(
      '不正利用を防ぐため、IPアドレスやウォレットアドレスを秘密鍵付きのハッシュ値に変換し、その値ごとのリクエスト数を一時的に記録します。',
    );
  });

  it('最終更新日と、日本語版を優先する条項がある', () => {
    const { container } = renderJa();
    expect(container).toHaveTextContent('最終更新日：2026年10月14日');
    expect(container).toHaveTextContent(
      '日本語版と英語版の内容に相違がある場合は、日本語版が優先します。',
    );
  });

  it('言語 Cookie・Accept-Language・ブラウザ保存のフラグを日本語版でも開示する', () => {
    const { container } = renderJa();
    expect(container).toHaveTextContent(
      '選んだ言語（日本語か英語）を覚えておくためのCookieを設定します。有効期間は1年間で、表示する言語を決めるためだけに使います。',
    );
    expect(container).toHaveTextContent(
      'ブラウザの言語設定を読み取って、日本語と英語のどちらで表示するかを決めます。言語設定は保存しません。',
    );
    expect(container).toHaveTextContent(
      '「NOROSIについて」の画面を一度表示したことと、言語を切り替えた直後に開き直すことの記録：この画面を自動で開くかどうかを決めるため。個人データは含まれません',
    );
    expect(container).toHaveTextContent('これらはすべて、ブラウザの設定で消去できます。');
  });

  it('権利の説明・請求の手続き・研究利用を日本語版でも開示する', () => {
    const { container } = renderJa();
    expect(container).toHaveTextContent(
      'ブロックチェーン上の記録そのものは、運営者には変更・削除できません。請求を受けた場合は、適用される法令に従い、運営者の管理下にある情報の取扱いについて対応を検討し、その結果をお知らせします。',
    );
    expect(container).toHaveTextContent(
      '運営者の氏名と住所ご本人からの求めに応じて、遅滞なくお知らせします。',
    );
    expect(container).toHaveTextContent('手数料手数料はかかりません。');
    expect(container).toHaveTextContent(
      '研究に用いる、個人を識別できない集計データは、論文の発表後10年間保存します。',
    );
    expect(container).not.toHaveTextContent('オンチェーンのデータは例外です');
  });

  it('外部送信の一覧・外的環境の把握・データ共有の設定を日本語版でも開示する', () => {
    const { container } = renderJa();
    expect(container).toHaveTextContent(
      '参照元として送信先に伝わるのは、NOROSIのドメイン（norosi.xyz）だけです。',
    );
    expect(container).toHaveTextContent(
      'インデクサーはその情報をいつでも誰にでも開示できるとしています',
    );
    expect(container).toHaveTextContent(
      'この確認はウォレットで承認する前に行うため、ミントをやめた場合も送信されています',
    );
    expect(container).toHaveTextContent('Googleとのデータ共有の設定は、すべてオフにしています。');
    expect(container).toHaveTextContent(
      'ただし、EU（欧州連合）、EEA（欧州経済領域）、英国からのアクセスでは、Google Analyticsによる計測をせず、アクセス解析のCookieも設定しません。アクセス元の地域は、GoogleがIPアドレスから判定します。',
    );
    expect(container).toHaveTextContent(
      '送信のタイミング：NOROSIのすべてのページで、表示したときから。Googleタグマネージャーは、すべての地域で読み込みます。Google Analyticsによる計測は、EU、EEA、英国からのアクセスでは行いません',
    );
    expect(container).toHaveTextContent(
      '送信される情報：Googleタグマネージャーの読み込みでは、IPアドレス、ブラウザなどのリクエスト情報、および参照元のNOROSIのドメイン。',
    );
    expect(container).not.toHaveTextContent('英国からのアクセスを除きます');
    expect(container).toHaveTextContent(
      '投稿は、確定する前ならキャンセルできます。ただし、残るのろしでは、ウォレットで承認する前の事前確認で、ミントの内容がAlchemyに送信されます（「ブラウザから外部に送信される情報」の節を参照）。',
    );
    expect(container.querySelectorAll('a[href="#browser-transmissions"]')).toHaveLength(2);
    expect(container).toHaveTextContent(
      '外国にある事業者の所在国である米国の個人情報の保護に関する制度は、個人情報保護委員会の公表資料で把握しています（外的環境の把握）。',
    );
    expect(container).toHaveTextContent('NOROSIの運営に利用する外部サービス');
    expect(container).not.toHaveTextContent('個人データを預ける');
    expect(container).toHaveTextContent('データベースは東京リージョン（日本）に置いています。');
    expect(container).toHaveTextContent(
      'Googleは、この場合、NOROSIのアクセス解析のデータを、アクセス解析のサービスの提供と維持のために使うとしています。',
    );
    expect(container).not.toHaveTextContent('ためにだけ使います');
    const text = container.textContent ?? '';
    expect(text.match(/おおむね5分から1時間/g)).toHaveLength(1);
  });

  it('英文が残っていない（ラテン文字は固有名詞と技術上の名前だけ）', () => {
    const { container } = renderJa();
    const words = container.textContent?.match(/[A-Za-z_][\w.@=-]*/g) ?? [];
    expect(words.filter((word) => !LATIN_IN_JA.has(word))).toEqual([]);
  });

  it('スタイルガイドの用語・表記に従い、日本語の中に空白（ソースの改行）が入っていない', () => {
    const text = renderJa().container.textContent ?? '';
    expect(text).not.toMatch(/狼煙|ののろし|ビーコン|シグナル|中継|鋳造|点火|失効|あなた/);
    expect(text).not.toMatch(/[!?〜※①-⑳]|\.\.\./);
    const ja = '　-ヿ一-鿿＀-￯';
    expect(text).not.toMatch(new RegExp(`[${ja}]\\s|\\s[${ja}]`));
  });

  it('言語の切り替えは英語版へリンクする', () => {
    const { container } = renderJa();
    const nav = within(container).getByRole('navigation', { name: '言語' });
    expect(within(nav).getByText('日本語')).toHaveAttribute('aria-current', 'true');
    expect(within(nav).getByRole('link', { name: 'English' })).toHaveAttribute(
      'href',
      '/en/privacy',
    );
  });

  it('リンク先は英語版と同じ', () => {
    const en = policyLinks(renderPage().container);
    const { container } = renderJa();
    expect(policyLinks(container)).toEqual(en);
  });
});
