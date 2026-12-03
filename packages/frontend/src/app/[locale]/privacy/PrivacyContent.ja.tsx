import { BODY, DateLine, ExternalLink, LINK_CLASS, SectionHeading } from './shared';

// Static literal — the date this copy was approved. Update on material changes.
const LAST_UPDATED = '2026年10月14日';

/**
 * Japanese Privacy Policy: a formal translation of PrivacyContent.en.tsx with the same
 * sections, links and commitments. Never break a line inside Japanese text: JSX renders the
 * line break as a space. Multi-word Latin names are string expressions ({'Google Analytics'})
 * so Prettier keeps each name on one line.
 */
export function PrivacyContentJa() {
  return (
    <>
      {/* Title + intro */}
      <section className="flex flex-col gap-2">
        <div className="py-2">
          <h1 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
            プライバシーポリシー
          </h1>
        </div>
        <DateLine>最終更新日：{LAST_UPDATED}</DateLine>
        <p className={BODY}>
          本プライバシーポリシー（以下「本ポリシー」といいます。）は、norosi.xyzで一般に公開しているサービス「NOROSI」について説明するものです。NOROSIは、個人（以下「運営者」といいます。）が運営する独立したプロジェクトです。本ポリシーでは、運営者が取得する情報、公開されて永続的に残る情報、オフチェーンにとどまる情報、およびNOROSIを利用する方（以下「利用者」といいます。）が選択できる事項を説明します。なお、本ポリシーにおいて「のろし」とは、NOROSIにおける位置情報付きの投稿をいいます。お問い合わせ先：
          <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
            info@norosi.xyz
          </a>
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>プライバシーの要点</SectionHeading>
        <ul className={`${BODY} ml-5 list-disc space-y-2`}>
          <li>
            ミントすると、ウォレットアドレス、座標、メッセージ、およびのろし同士のつながりが、Polygonブロックチェーン上で公開され、永続的に残ります。これらは変更も削除もできません。
          </li>
          <li>
            消えるのろしは、ウォレットアドレスを含めずにオフチェーンで保存され、24時間以内に表示されなくなります。
          </li>
          <li>
            NOROSIが端末の位置情報にアクセスするのは、ブラウザで許可された後に限られます。また、その目的は、地図の表示、標高と天気の取得、および「のろし」の作成に限られます。
          </li>
          <li>
            運営者は、個人データを販売しません。また、正確な座標、ウォレットアドレス、トランザクションハッシュ、トークンID、および特定のオンチェーン記録を示す識別子は、いずれもアクセス解析に送信しません。
          </li>
          <li>
            一部のデータは、日本の外にある事業者を含む外部サービス事業者（地図、ウォレット、ブロックチェーン、ホスティング、アクセス解析）が取り扱います。ブラウザから事業者に直接送られる情報は、
            <a href="#browser-transmissions" className={LINK_CLASS}>
              「ブラウザから外部に送信される情報」
            </a>
            の節に一覧があります。
          </li>
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>ブロックチェーン上のデータと永続性</SectionHeading>
        {/* Important callout — styled block, deliberately NOT a heading */}
        <div className="rounded-xl bg-stone-100 p-4">
          <p className={BODY}>
            <strong className="text-stone-800">
              ブロックチェーン上の記録は公開され、永続的に残ります。
            </strong>
            NFTがミントされると、ミントで使われた受け取り先のウォレットアドレス、トークンIDに含まれる座標、メッセージ、および他の「のろし」とのつながり（ある場合）が、Polygon上に永続的に記録され、誰でも読み取れる状態になります。NOROSIのコントラクトには削除や「バーン」の機能がないため、運営者は、利用者から依頼があった場合でも、これらを変更・削除できません。これらの情報が永久に公開されてもよい場合にのみ、ミントしてください。
          </p>
        </div>
        <p className={BODY}>
          NFTは後に譲渡されることがあるため、現在の所有者が、ミントした人や、記録された場所にいた人であるとは限りません。ウォレットアドレスとトークンIDは、氏名を含まない公開の識別子であり、それだけで特定の個人を識別できるとは限りません。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>取得する情報と利用目的</SectionHeading>
        <ul className={`${BODY} ml-5 list-disc space-y-2`}>
          <li>
            <strong className="text-stone-800">ウォレット情報</strong>
            ：接続したウォレットの公開アドレスです。サインインする場合は、ウォレットを管理していることを確認するため、署名済みのサインイン用メッセージと、短時間だけ有効なチャレンジも処理します。ミントした場合、このアドレスはブロックチェーン上に記録されます。
          </li>
          <li>
            <strong className="text-stone-800">端末の位置情報</strong>
            ：許可された後に限り、ブラウザを通じて取得します。地図上への現在地の表示、標高と天気の取得、および「のろし」の作成に利用します。NOROSIのURLに含まれる座標は、URLそのものに由来するもので、端末の位置情報を読み取ったものではありません。
          </li>
          <li>
            <strong className="text-stone-800">メッセージ</strong>
            ：のろしに添えるテキストです（画面では「ことば」と表示しています）。
          </li>
          <li>
            <strong className="text-stone-800">のろし同士のつながり</strong>
            ：他の「のろし」をリレーした場合、NOROSIがつながりの広がりを表示できるよう、そのつながりを記録します。のろしをミントした場合、つながりはPolygon上で公開され、永続的に残ります。消えるのろしの場合、つながりは、のろしの記録の一部として保存され、のろしと一緒に削除されます。
          </li>
          <li>
            <strong className="text-stone-800">IPアドレスとリクエスト情報</strong>
            ：NOROSIの利用時に、NOROSIのインフラストラクチャが受信します。運営者は、NOROSIの提供と安全確保、不正利用の防止、およびリクエスト数の制限のためにこれを利用します。また、後述の期間、運用ログに含まれる場合があります。IPアドレスをのろしと一緒に保存することはなく、サーバーのアプリケーションログのメッセージに正確な緯度・経度を明示的に含めることもありません。
          </li>
        </ul>
        <p className={BODY}>
          運営者は、利用者が求めるサービスを提供し、その安全性と信頼性を保つために、これらの情報を取り扱います。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>消えるのろし</SectionHeading>
        <p className={BODY}>
          消えるのろしは、ウォレットを接続していてもいなくても作成できます。運営者は、消えるのろしを地図上に表示するため、その座標、メッセージ、および他の「のろし」とのつながり（ある場合）をオフチェーンで保存します。消えるのろしの記録には、ウォレットアドレスは保存されません。消えるのろしは、24時間以内に表示されなくなります。記録を削除する時期は、「保存期間」の節に記載しています。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>外部サービス事業者</SectionHeading>
        <p className={BODY}>
          NOROSIの運営にあたり、一部のデータは外部の事業者や機関が取り扱います。この節では、NOROSIのサーバーが事業者に送るものと、運営者が利用するサービスに保存されるものを説明します。利用者のブラウザから事業者に直接送られるものは、次の「ブラウザから外部に送信される情報」の節で説明します。
        </p>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">
              {'Amazon Web Services'}（{'Amazon Web Services Japan G.K.'}、日本）
            </dt>
            <dd>
              NOROSIのホスティング事業者です。リクエストの処理、運用ログの保管、および消えるのろしの保存を、東京リージョン（日本）で行います。コンテンツの配信では、利用者に近い世界各地の配信拠点を経由することがあります。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Upstash（{'Upstash, Inc.'}、米国）</dt>
            <dd>
              不正利用を防ぐため、IPアドレスやウォレットアドレスを秘密鍵付きのハッシュ値に変換し、その値ごとのリクエスト数を一時的に記録します。1回だけ使えるサインイン用のコードと、標高照会のキャッシュも保存します。データベースは東京リージョン（日本）に置いています。データの取扱いの条件は、Upstashの
              <ExternalLink href="https://upstash.com/trust/dpa.pdf">データ処理契約</ExternalLink>
              で公表されています。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              <ExternalLink href="https://open-meteo.com/en/terms">Open-Meteo</ExternalLink>（
              {'OpenMeteo GmbH'}、スイス）と
              <ExternalLink href="https://maps.gsi.go.jp/development/elevation_s.html">
                国土地理院
              </ExternalLink>
              （日本）
            </dt>
            <dd>
              標高と天気の取得では、ブラウザではなくNOROSIのサーバーがこれらに問い合わせるため、利用者のIPアドレスがこれらに伝わることはありません。送信するのは照会に必要な座標だけであり、Open-Meteoは、ログを90日後に削除するとしています。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              Alchemy（{'Alchemy Insights, Inc.'}、米国）
            </dt>
            <dd>
              ミントのための署名を発行するときなどに、NOROSIのサーバーがブロックチェーン上の公開データを読み取るために使います。照会には、ウォレットアドレスやトークンIDが含まれます。このサーバーからの照会では、利用者のIPアドレスは送りません。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              さくらインターネット（さくらインターネット株式会社、日本）
            </dt>
            <dd>
              info@norosi.xyzへのメールは、さくらインターネットのメールサーバーで受信・保存します。お問い合わせへの対応のため、メールの本文とメールアドレスを取り扱います。
            </dd>
          </div>
        </dl>
        <p className={BODY}>
          データは、日本国外で取り扱われることがあります。日本の外にある事業者の所在国における個人情報の保護に関する制度は、個人情報保護委員会の
          <ExternalLink href="https://www.ppc.go.jp/enforcement/infoprovision/laws/">
            「諸外国・地域の法制度」
          </ExternalLink>
          で確認できます。
        </p>
      </section>

      <section id="browser-transmissions" className="flex flex-col gap-2">
        <SectionHeading>ブラウザから外部に送信される情報</SectionHeading>
        <p className={BODY}>
          NOROSIのページを表示したり操作したりすると、利用者のブラウザから、次の事業者に情報が送信されます。どの送信でも、送信先は、利用者のIPアドレスと、ブラウザの種類などの一般的なリクエスト情報を受け取ります。参照元として送信先に伝わるのは、NOROSIのドメイン（norosi.xyz）だけです。送信先での情報の取扱いは、各事業者のプライバシーポリシーに従います。
        </p>
        <dl className={`${BODY} space-y-3`}>
          <div>
            <dt className="font-bold text-stone-800">
              {'Google Analytics'}（Googleタグマネージャーを含みます）
            </dt>
            <dd>送信先：{'Google LLC'}（米国）</dd>
            <dd>
              送信のタイミング：NOROSIのすべてのページで、表示したときから。Googleタグマネージャーは、すべての地域で読み込みます。
              {'Google Analytics'}
              による計測は、EU、EEA、英国からのアクセスでは行いません
            </dd>
            <dd>
              送信される情報：Googleタグマネージャーの読み込みでは、IPアドレス、ブラウザなどのリクエスト情報、および参照元のNOROSIのドメイン。
              {'Google Analytics'}
              の計測では、閲覧したページの種類、NOROSI内での操作、ブラウザと端末の情報、IPアドレスから推定されるおおよその位置、Cookieに保存したブラウザ識別子などの利用データ（座標、ウォレットアドレス、トークンIDなどは含みません。詳しくは
              <a href="#cookies-analytics" className={LINK_CLASS}>
                「Cookieとアクセス解析」
              </a>
              の節）
            </dd>
            <dd>
              NOROSIの利用目的：Googleタグマネージャーは、計測のためのタグの配信と実行の制御。
              {'Google Analytics'}
              は、利用状況の把握、信頼性の監視、プロダクトの改善、および研究（個人を識別できない集計データとして）
            </dd>
            <dd>
              送信先の利用目的：NOROSIへのアクセス解析の提供と、そのサービスの維持。Googleとのデータ共有の設定は、すべてオフにしています（
              <ExternalLink href="https://policies.google.com/technologies/partner-sites">
                Googleによるデータの使用
              </ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">OpenFreeMap（地図）</dt>
            <dd>送信先：{'Hyperknot Software Kft.'}（ハンガリー）</dd>
            <dd>送信のタイミング：地図を表示したとき（AR画面の地図を含みます）</dd>
            <dd>送信される情報：表示している地図の範囲を示す地図タイルの番号</dd>
            <dd>NOROSIの利用目的：地図の表示</dd>
            <dd>
              送信先の利用目的：地図の配信、サービスの維持と改善、およびセキュリティと不正の防止（
              <ExternalLink href="https://openfreemap.org/privacy/">
                プライバシーポリシー
              </ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">CARTO（地図画像）</dt>
            <dd>送信先：{'CartoDB Inc.'}（米国）</dd>
            <dd>送信のタイミング：NFTの詳細やコレクションを表示したときと、ミントしたとき</dd>
            <dd>
              送信される情報：地図画像の範囲を示す地図タイルの番号。ミントの演出では、のろしを上げた場所のまわりの地図画像を取得します
            </dd>
            <dd>NOROSIの利用目的：地図画像の表示</dd>
            <dd>
              送信先の利用目的：地図の配信と保護（不正の防止、リクエスト数の制限）。CARTOは、集計して個人を識別できなくした情報を、自社の事業に使うことがあるとしています（
              <ExternalLink href="https://carto.com/privacy">プライバシーポリシー</ExternalLink>）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              {'The Graph'}（ブロックチェーンのデータの照会）
            </dt>
            <dd>
              送信先：{'The Graph Foundation'}
              （ケイマン諸島）が運営するゲートウェイと、そこから照会を受け取る独立したインデクサー（
              {'The Graph'}のネットワークに参加する事業者で、所在国は事業者ごとに異なります）
            </dd>
            <dd>
              送信のタイミング：地図、AR画面、コレクション、NFTの詳細、およびつながりを表示したとき
            </dd>
            <dd>
              送信される情報：照会の内容。表示している地図の範囲や現在地のまわりを示す地図上の区画の番号（最も細かいもので一辺が約9mの六角形）、トークンID、ツリーの番号、およびコレクションを見るときのウォレットアドレスが含まれます
            </dd>
            <dd>NOROSIの利用目的：ブロックチェーン上にあるのろしのデータの読み込み</dd>
            <dd>
              送信先の利用目的：照会の処理、サービスの管理と改善、およびセキュリティと不正の防止。
              {'The Graph'}
              のプライバシーポリシーでは、照会の内容をインデクサーに開示し、インデクサーはその情報をいつでも誰にでも開示できるとしています（
              <ExternalLink href="https://thegraph.com/privacy/">プライバシーポリシー</ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Alchemy（ブロックチェーンへの接続）</dt>
            <dd>送信先：{'Alchemy Insights, Inc.'}（米国）</dd>
            <dd>送信のタイミング：ウォレットを接続しているときや、ミントするときなど</dd>
            <dd>
              送信される情報：ブロックチェーンの読み取りの依頼（トークンIDやウォレットアドレスなど）。ミントの前には、実行できるかの確認と手数料（ガス代）の見積もりのため、ミントの内容（受け取るウォレットアドレス、座標、メッセージ、つながり、署名）も送ります。この確認はウォレットで承認する前に行うため、ミントをやめた場合も送信されています
            </dd>
            <dd>NOROSIの利用目的：ブロックチェーンの状態の読み取りと、ミントの事前の確認</dd>
            <dd>
              送信先の利用目的：サービスの提供・運用・品質改善、セキュリティの確保、および不正利用の防止。Alchemyは、集計して個人を識別できなくした情報を、その他の適法な目的にも使うことがあるとしています（
              <ExternalLink href="https://legal.alchemy.com/">
                利用規約・データ処理契約
              </ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">WalletConnect（ウォレット接続サービス）</dt>
            <dd>送信先：{'Reown, Inc.'}（米国）</dd>
            <dd>
              送信のタイミング：MetaMaskの拡張機能がないパソコンで、スマートフォンのMetaMaskとQRコードで接続するとき
            </dd>
            <dd>
              送信される情報：暗号化された接続のメッセージ（送信先は中身を読めない設計です）と、ブラウザとソフトウェアの情報
            </dd>
            <dd>NOROSIの利用目的：ウォレットとの接続</dd>
            <dd>
              送信先の利用目的：サービスの提供。Reownのプライバシーポリシーは、このほかに利用状況の分析、研究開発、マーケティング、および不正の防止を挙げています（
              <ExternalLink href="https://reown.com/privacy-policy">
                プライバシーポリシー
              </ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">MetaMask（ウォレット接続サービス）</dt>
            <dd>送信先：{'Consensys Software Inc.'}（米国）</dd>
            <dd>
              送信のタイミング：スマートフォンのブラウザでMetaMaskに接続するとき（MetaMaskのアプリ内のブラウザや、パソコンの拡張機能を使う場合を除きます）
            </dd>
            <dd>
              送信される情報：NOROSIの名前とURL、接続用のチャネルID、および暗号化された接続のメッセージ
            </dd>
            <dd>NOROSIの利用目的：ウォレットとの接続</dd>
            <dd>
              送信先の利用目的：接続の通信の取り次ぎ、サービスの基本的な機能の提供、および攻撃や不正の防止（
              <ExternalLink href="https://metamask.io/privacy-notice">
                プライバシーポリシー
              </ExternalLink>
              ）
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">{'Base Account'}（Coinbase）</dt>
            <dd>送信先：{'Coinbase Bermuda Technologies Limited'}（バミューダ）</dd>
            <dd>送信のタイミング：接続の画面で{'Base Account'}を選んだとき</dd>
            <dd>
              送信される情報：NOROSIの名前とアイコン、接続するネットワーク、および接続や署名の依頼の内容。
              {'Base Account'}
              を選ぶとCoinbaseのウィンドウが開き、そこでの情報の取扱いはCoinbaseのプライバシーポリシーに従います
            </dd>
            <dd>NOROSIの利用目的：{'Base Account'}での接続と署名</dd>
            <dd>
              送信先の利用目的：{'Coinbase Wallet Account'}（旧称{'Base Account'}）の提供（
              <ExternalLink href="https://wallet.coinbase.com/privacy-policy">
                プライバシーポリシー
              </ExternalLink>
              ）
            </dd>
          </div>
        </dl>
        <p className={BODY}>
          「OpenSeaで見る」を選んだ場合は、OpenSeaのページに移動します。このとき、OpenSeaは、リンクに含まれる公開のコントラクト識別子とトークン識別子を受け取ります。
        </p>
      </section>

      <section id="cookies-analytics" className="flex flex-col gap-2">
        <SectionHeading>Cookieとアクセス解析</SectionHeading>
        <p className={BODY}>
          NOROSIは、サインインの状態を保つためにCookieを使用します。このCookieの有効期間は約1時間で、NOROSIにのみ送信されます。また、言語切り替えで言語を選んだ場合は、選んだ言語（日本語か英語）を覚えておくためのCookieを設定します。有効期間は1年間で、表示する言語を決めるためだけに使います。このCookieがないときは、ブラウザの言語設定を読み取って、日本語と英語のどちらで表示するかを決めます。言語設定は保存しません。
        </p>
        <p className={BODY}>
          運営者は、公開しているサービスの利用状況の把握、信頼性の監視、およびプロダクトの改善のために、
          {'Google Analytics'}
          を利用しています。利用データは、最初に開いたページから自動的に収集されます。収集されるのは、閲覧したページの大まかな種類、一部の情報を取り除いたページタイトル、参照元ウェブサイトのドメイン、プロダクト内での操作、セッションとエンゲージメントに関する情報、ブラウザと端末に関する情報、IPアドレスから推定されるおおよその位置、および氏名を含まないブラウザ識別子です。Googleは、IPアドレスをおおよその位置の推定に使用し、データを記録する前に元のIPアドレスを破棄するとしています。ただし、EU（欧州連合）、EEA（欧州経済領域）、英国からのアクセスでは、
          {'Google Analytics'}
          による計測をせず、アクセス解析のCookieも設定しません。アクセス元の地域は、GoogleがIPアドレスから判定します。
        </p>
        <p className={BODY}>
          Googleとのデータ共有の設定は、すべてオフにしています。Googleは、この場合、NOROSIのアクセス解析のデータを、アクセス解析のサービスの提供と維持のために使うとしています。また、アクセス解析のデータを、Googleアカウントにログインしている利用者の情報と関連付ける機能は使っていません。
        </p>
        <p className={BODY}>
          また、運営者は、アクセス解析の結果を、個人を識別できない集計データ（統計情報）にしたうえで、研究や学術的な発表（論文、学会発表など）に利用することがあります。公表したり、研究の関係者と共有したりするのは、この集計データだけです。個人を識別できる情報や、特定のオンチェーン記録と結び付く情報は、公表も共有もしません。個人を識別できる形の記録を研究に利用する場合は、事前にご本人の同意を得ます。
        </p>
        <p className={BODY}>
          <strong className="text-stone-800">
            運営者は、正確な座標、ウォレットアドレス、トランザクションハッシュ、トークンID、および特定のオンチェーン記録を示す識別子を、いずれもアクセス解析に送信しません。
          </strong>
          ウォレットアドレスやオンチェーンの識別子は公開されていますが、これらをブラウザやセッションの情報と組み合わせると、アクセス解析上の行動と、公開されたブロックチェーン上の行動との間に、新たな結び付きが生まれることになります。そのため、これらを除外しています。運営者はアクセス解析を広告に利用しておらず、NOROSIの
          {'Google Analytics'}プロパティは{'Google Ads'}とリンクしていません。
        </p>
        <p className={BODY}>
          {'Google Analytics'}は、<code>_ga</code>
          などのCookieを設定することがあります。アクセス解析のCookieは、ブラウザの設定でブロックまたは削除できます。アクセス解析のCookieだけをブロックしても、通常、ウォレットでのサインインには影響しません。ただし、上記のサインイン用のCookieは必須のため、すべてのCookieをブロックするとサインインできなくなる場合があります。Cookieをブロックするだけでは、
          {'Google Analytics'}へのリクエストをすべて防げるとは限りません。サイトでの行動データが
          {'Google Analytics'}に提供されないようにするには、
          <ExternalLink href="https://tools.google.com/dlpage/gaoptout">
            Google Analyticsのオプトアウト用ブラウザアドオン
          </ExternalLink>
          を利用できます。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>ブラウザに保存される情報</SectionHeading>
        <p className={BODY}>
          NOROSIは、アプリを動作させるため、サインイン用のCookieのほかに、次の情報をブラウザに保存します。
        </p>
        <ul className={`${BODY} ml-5 list-disc space-y-2`}>
          <li>
            ウォレット接続の設定と、サインインしたウォレットのアドレス：ウォレットとの接続を保つため（サインインの認証情報そのものではありません）
          </li>
          <li>
            ブロックチェーン上で公開されている「のろし」のデータのコピー：読み込みを速くするため
          </li>
          <li>一時的な画面の状態：操作中の画面を保つため</li>
          <li>
            「NOROSIについて」の画面を一度表示したことと、言語を切り替えた直後に開き直すことの記録：この画面を自動で開くかどうかを決めるため。個人データは含まれません
          </li>
        </ul>
        <p className={BODY}>
          保存する期間の目安は「保存期間」の節に記載しています。これらはすべて、ブラウザの設定で消去できます。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>保存期間</SectionHeading>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">オンチェーンのデータ</dt>
            <dd>
              ウォレットアドレス、座標、メッセージ、およびのろし同士のつながりは、永続的に残り、削除できません。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">消えるのろし</dt>
            <dd>
              24時間以内に表示されなくなります。消えたのろしの記録は、通常、数日以内に削除されます。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">サインインのセッション</dt>
            <dd>
              約1時間です。サインインとリクエスト数の制限に使う短期間のセキュリティの記録（Upstash）は、おおむね5分から1時間で期限が切れます。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">照会結果のキャッシュ</dt>
            <dd>
              標高の照会結果は、正確な座標ではなく、約25mの小さな地図上の区画を単位として、最長で約1か月キャッシュします。天気の照会結果は最長で約30分です。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">ブラウザ内のデータ</dt>
            <dd>
              公開されている「のろし」のデータのコピーは、通常、約7日を過ぎると、NOROSIの利用中に定期的に行う処理で削除されます。NOROSIを開かない場合は、それより長く残ることがあります。画面の状態はタブを閉じるまで、ウォレットの設定は変更するかブラウザのデータを消去するまで残ります。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">アクセス解析</dt>
            <dd>
              {'Google Analytics'}
              のデータ保持期間は、ユーザー単位とイベント単位のデータのどちらも14か月に設定しています。ユーザー単位のデータは、同じブラウザで新たな操作があるたびに、保持期間が延長されます。期間を過ぎたデータは、毎月の処理で自動的に削除されます。この設定は、個人と結び付かない集計済みの標準レポートには適用されません。アクセス解析のCookieは、それより前に削除しない限り、最長で約2年間残ることがあります。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">研究用の集計データ</dt>
            <dd>研究に用いる、個人を識別できない集計データは、論文の発表後10年間保存します。</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">サーバーのログ</dt>
            <dd>
              サーバーのアプリケーションログは約1か月間保存します。公開しているNOROSIのサービスでは、コンテンツ配信やセキュリティのためのアクセスログの記録を有効にしていません。
            </dd>
          </div>
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>カメラとモーションセンサー</SectionHeading>
        <p className={BODY}>
          AR画面では、周囲の空間にのろしを配置するため、カメラとモーションセンサーへのアクセスをブラウザに求めます。カメラの映像とモーションセンサーのデータは端末内で使われ、NOROSIにも第三者にも送信されません。アクセスは拒否することも、設定でオフにすることもできます。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>利用者の選択と権利</SectionHeading>
        <p className={BODY}>
          端末の位置情報を共有するかどうかは利用者が決めることができ、その許可はブラウザや端末の設定でいつでも取り消せます。送信の前に、NOROSIは、作成するのろしがオンチェーンで永続的に残るものか、オフチェーンの一時的なものかを表示します。投稿は、確定する前ならキャンセルできます。ただし、残るのろしでは、ウォレットで承認する前の事前確認で、ミントの内容がAlchemyに送信されます（
          <a href="#browser-transmissions" className={LINK_CLASS}>
            「ブラウザから外部に送信される情報」
          </a>
          の節を参照）。
        </p>
        <p className={BODY}>
          運営者が保有する個人データについて、ご本人は、利用目的の通知、開示（第三者提供の記録の開示を含みます）、内容の訂正・追加・削除、利用の停止・消去、および第三者への提供の停止を求めることができます。居住地や適用される法令によっては、このほかの権利を有する場合があり、居住地のデータ保護当局に苦情を申し立てられる場合もあります。運営者は、適用される法令が定める期間内に回答します。
        </p>
        <p className={BODY}>
          ブロックチェーン上の記録そのものは、運営者には変更・削除できません。請求を受けた場合は、適用される法令に従い、運営者の管理下にある情報の取扱いについて対応を検討し、その結果をお知らせします。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>開示などの請求の手続き</SectionHeading>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">受付の方法</dt>
            <dd>
              <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
                info@norosi.xyz
              </a>
              へのメールで受け付けます。請求の内容と、対象となる情報（ウォレットアドレス、のろしを上げた日時や場所など）をお知らせください。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">本人確認</dt>
            <dd>
              ご本人からの請求であることを確認するため、メールでのやり取りをお願いします。ウォレットに関わる情報の場合は、そのウォレットでの署名をお願いすることがあります。代理人による請求の場合は、代理権を確認できる書類をお願いすることがあります。
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">回答の方法</dt>
            <dd>原則として、メールで回答します。</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">手数料</dt>
            <dd>手数料はかかりません。</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">運営者の氏名と住所</dt>
            <dd>ご本人からの求めに応じて、遅滞なくお知らせします。</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">苦情・相談の窓口</dt>
            <dd>個人情報の取扱いに関する苦情や相談も、上記のメールアドレスで受け付けます。</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">安全管理のための措置</dt>
            <dd>
              NOROSIとの通信は、HTTPSで暗号化しています。NOROSIの管理用のアカウント（クラウドサービスの管理画面や鍵）を使えるのは運営者だけで、アクセス権限は作業に必要な範囲に限るようにしています。取得・保存する情報は必要なものに限り（たとえば、消えるのろしの記録にはウォレットアドレスやIPアドレスを保存しません）、「保存期間」の節のとおり削除します。NOROSIの運営に利用する外部サービス（
              {'Amazon Web Services'}
              、Upstash、Google、さくらインターネット、Alchemy）は、各事業者が公表している利用規約などを確認したうえで利用し、契約の相手方とその所在国（日本と米国）を確認しています。このうち
              {'Amazon Web Services'}
              とUpstashについては、データの保存場所が東京リージョン（日本）であることも確認しています。外国にある事業者の所在国である米国の個人情報の保護に関する制度は、個人情報保護委員会の公表資料で把握しています（外的環境の把握）。
            </dd>
          </div>
        </dl>
      </section>

      {/* The Japanese version prevails (operator's decision, 2026-10-12). This section is
          the only place that says so; change it here and in PrivacyContent.en.tsx. */}
      <section className="flex flex-col gap-2">
        <SectionHeading>日本語版と英語版</SectionHeading>
        <p className={BODY}>
          本ポリシーは、日本語版と英語版を用意しています。日本語版と英語版の内容に相違がある場合は、日本語版が優先します。
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>お問い合わせ</SectionHeading>
        <p className={BODY}>
          プライバシーに関する質問、データに関する請求、技術的な質問、不具合の報告は、
          <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
            info@norosi.xyz
          </a>
          までメールでご連絡ください。
        </p>
      </section>
    </>
  );
}
