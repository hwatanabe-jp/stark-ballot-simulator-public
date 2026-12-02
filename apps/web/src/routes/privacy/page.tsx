'use client';

import { useLanguage } from '@stark-ballot/web/hooks/useLanguage';
import {
  LegalPageLayout,
  LegalSection,
  LegalSubSection,
  LegalList,
  LegalTable,
} from '@stark-ballot/web/components/legal/LegalPageLayout';

/**
 * PrivacyPolicyPage - プライバシーポリシーページ
 *
 * 日本語/英語コンテンツをハードコード。useLanguage() で言語切替。
 */

const content = {
  ja: {
    title: 'プライバシーポリシー（STARK Ballot Simulator）',
    effectiveDateLabel: '施行日',
    effectiveDate: '2026-12-02',
    intro:
      '本ポリシーは、stark-ballot-sim.hwatanabe.dev で提供する「STARK Ballot Simulator」（以下「本サービス」）における情報の取り扱いを説明します。',
    sections: {
      nature: {
        title: '1. 本サービスの性質',
        content: '本サービスは、暗号技術を用いた検証可能な投票の学習・デモ目的の概念実証（PoC）です。',
      },
      collection: {
        title: '2. 収集する情報',
        userInput: {
          title: '2.1 あなたが入力する情報',
          items: ['投票選択肢（A〜E）', '改ざんシナリオの選択（S0〜S5）'],
          note: '本サービスは、氏名・メールアドレス等の個人情報の入力を求めません。投票選択肢は、コミットメントの計算に使う乱数とともにサーバーへ送信され、サーバーに保存されます。',
        },
        automatic: {
          title: '2.2 自動的に収集される情報',
          items: [
            'IPアドレス: 不正アクセス防止のためのレート制限と、Turnstile の検証に使用。ログには、アドレスそのものではなく、ソルト付きハッシュの一部を記録',
            'アクセスログ: リクエスト日時、メソッド、経路のパターン、応答ステータス、処理時間、エラー情報、集計 ID、セッション ID のソルト付きハッシュ',
          ],
        },
        browser: {
          title: '2.3 端末に保存される情報（Cookie / Local Storage / Session Storage）',
          items: [
            'セッション情報: セッションの識別情報とアクセス用トークン、投票内容、コミットメント、検証用データ（localStorage）',
            'タブ競合防止のロック情報: セッションを現在のタブに紐づけるための情報（sessionStorage）',
            'ナレッジパネル: 検証プロセスの記録（教育目的の表示用、localStorage）',
            '言語設定: 表示言語の選択（日本語/英語、cookie および localStorage）',
            'Cloudflare の cookie: 不正アクセス対策の確認が行われた場合に、Cloudflare が設定することがあります',
          ],
        },
      },
      purpose: {
        title: '3. 利用目的',
        items: [
          '本サービスの提供（投票・集計・検証フローの実行）',
          '不正アクセス・スパム対策（レート制限）',
          '障害解析・品質改善',
        ],
      },
      retention: {
        title: '4. データの保存期間',
        server: {
          title: 'サーバー側',
          headers: ['データ', '保持期間'],
          rows: [
            [
              'セッション・投票データ',
              '最後の操作から、投票中は30分、集計・検証中は2時間で失効。失効後、数日以内に削除',
            ],
            ['IPアドレス（レート制限）', '最長24時間で失効。失効後、数日以内に削除'],
            ['上記データの復旧用バックアップ', '35日'],
            [
              '証明データ（S3。投票内容を含む集計入力、証明、検証レポート）',
              '7日で失効し、その後7日で完全に削除（処理の都合で数日延びることがあります）',
            ],
            ['ログ（API、アプリケーション、集計の実行記録）', '180日'],
            ['監査ログ（CloudTrail）', '90日'],
          ],
        },
        browser: {
          title: 'ブラウザ側',
          headers: ['データ', '保持期間'],
          rows: [
            ['セッション情報', '最後の操作から、投票中・集計中は30分、検証中は24時間。期限後は次回のアクセス時に削除'],
            ['ナレッジパネル', 'セッションの削除またはリセットまで'],
            ['言語設定', 'cookie は1年、localStorage は削除するまで'],
          ],
        },
        note: 'ブラウザに保存されたデータは、ブラウザの設定から削除できます。ブラウザのデータを削除しても、サーバー側のデータは上の期間まで残ります。',
      },
      thirdParty: {
        title: '5. 第三者サービスの利用',
        intro: '本サービスは以下のサービスを利用しています。これらのサービスにデータが送信・保存される場合があります。',
        services: [
          'Cloudflare: 通信の中継と不正アクセス対策（Turnstile）。本サービスへの通信は Cloudflare を経由し、IPアドレス、User-Agent、アクセス先URLを含むリクエストの内容を Cloudflare が処理します。Turnstile の表示と検証のため、トークンとIPアドレスが Cloudflare に送信されます。',
          'Amazon Web Services (AWS): インフラ基盤。データは AWS の東京リージョンに保存されます。配信には CloudFront のエッジ拠点を使います。',
        ],
        turnstileNotice:
          'Turnstileは画面に表示せず、バックグラウンドで検証を行う場合があります。詳細は次を参照してください。',
        note: '個人情報を第三者に販売することはありません。',
      },
      amendment: {
        title: '6. 改定',
        content: '本ポリシーは必要に応じて改定します。改定後の内容は本サービス上で公表した時点から適用されます。',
      },
    },
  },
  en: {
    title: 'Privacy Policy (STARK Ballot Simulator)',
    effectiveDateLabel: 'Effective Date',
    effectiveDate: '2026-12-02',
    intro:
      'This policy explains how I handle information in "STARK Ballot Simulator" (the "Service") provided at stark-ballot-sim.hwatanabe.dev.',
    sections: {
      nature: {
        title: '1. Nature of the Service',
        content:
          'This Service is a proof of concept (PoC) for educational and demonstration purposes, showcasing verifiable voting using cryptographic technology.',
      },
      collection: {
        title: '2. Information I Collect',
        userInput: {
          title: '2.1 Information You Provide',
          items: ['Vote choice (A through E)', 'Tamper scenario selection (S0 through S5)'],
          note: 'This Service does not require you to provide personal information such as your name or email address. Your vote choice is sent to the server together with the random value used for its commitment, and both are stored on the server.',
        },
        automatic: {
          title: '2.2 Automatically Collected Information',
          items: [
            'IP address: Used for rate limiting to prevent unauthorized access and for Turnstile verification. Logs record a truncated salted hash of it, not the address itself',
            'Access logs: Request timestamps, method, route pattern, response status, latency, error information, finalization ID, and a salted hash of the session ID',
          ],
        },
        browser: {
          title: '2.3 Information Stored on Your Device (Cookies / Local Storage / Session Storage)',
          items: [
            'Session information: Session identifiers and access token, vote content, commitments, and verification data (localStorage)',
            'Tab lock information: Data used to bind the active session to the current tab (sessionStorage)',
            'Knowledge panel: Records of the verification process for educational display (localStorage)',
            'Language preference: Display language selection (Japanese/English, stored in cookies and localStorage)',
            'Cloudflare cookies: Cloudflare may set a cookie when it runs a security check',
          ],
        },
      },
      purpose: {
        title: '3. Purpose of Use',
        items: [
          'Providing the Service (executing voting, aggregation, and verification flows)',
          'Preventing unauthorized access and spam (rate limiting)',
          'Troubleshooting and quality improvement',
        ],
      },
      retention: {
        title: '4. Data Retention Period',
        server: {
          title: 'Server-side',
          headers: ['Data', 'Retention Period'],
          rows: [
            [
              'Session/voting data',
              'Expires after the last activity: 30 min during voting, 2 hours during aggregation and verification. Deleted within a few days after expiry',
            ],
            ['IP address (rate limiting)', 'Expires within 24 hours. Deleted within a few days after expiry'],
            ['Recovery backups of the data above', '35 days'],
            [
              'Proof data (S3: aggregation input including vote content, proofs, verification reports)',
              'Expires after 7 days and is permanently deleted 7 days later (processing can add a few days)',
            ],
            ['Logs (API, application, aggregation runs)', '180 days'],
            ['Audit logs (CloudTrail)', '90 days'],
          ],
        },
        browser: {
          title: 'Browser-side',
          headers: ['Data', 'Retention Period'],
          rows: [
            [
              'Session information',
              'After the last activity: 30 min during voting and aggregation, 24 hours during verification. Removed on the next visit after expiry',
            ],
            ['Knowledge panel', 'Until the session is removed or reset'],
            ['Language preference', 'Cookie: 1 year. localStorage: until manually deleted'],
          ],
        },
        note: 'Data stored in your browser can be deleted through your browser settings. Deleting browser data does not delete the server-side data, which remains for the periods above.',
      },
      thirdParty: {
        title: '5. Third-Party Services',
        intro:
          'This Service uses the following services. Your data may be transmitted to and stored by these services.',
        services: [
          'Cloudflare: Traffic proxy and security measures (Turnstile). Requests to this Service pass through Cloudflare, which processes their contents, including IP address, User-Agent and accessed URLs. Tokens and IP addresses are sent to Cloudflare for Turnstile rendering and verification.',
          'Amazon Web Services (AWS): Infrastructure platform. Data is stored in the AWS Tokyo region. Delivery uses CloudFront edge locations.',
        ],
        note: 'I do not sell personal information to third parties.',
        turnstileNotice:
          'Turnstile may run verification in the background without displaying a widget. For details, see:',
      },
      amendment: {
        title: '6. Amendments',
        content:
          'This policy may be amended as necessary. Amended content will take effect upon publication on this Service.',
      },
    },
  },
} as const;

export default function PrivacyPolicyPage(): React.ReactElement {
  const { language } = useLanguage();
  const c = content[language];
  const s = c.sections;

  return (
    <LegalPageLayout document={c}>
      {/* 1. 本サービスの性質 */}
      <LegalSection title={s.nature.title}>
        <p>{s.nature.content}</p>
      </LegalSection>

      {/* 2. 収集する情報 */}
      <LegalSection title={s.collection.title}>
        <LegalSubSection title={s.collection.userInput.title}>
          <LegalList items={s.collection.userInput.items} />
          <p className="mt-2 text-text-muted">{s.collection.userInput.note}</p>
        </LegalSubSection>

        <LegalSubSection title={s.collection.automatic.title}>
          <LegalList items={s.collection.automatic.items} />
        </LegalSubSection>

        <LegalSubSection title={s.collection.browser.title}>
          <LegalList items={s.collection.browser.items} />
        </LegalSubSection>
      </LegalSection>

      {/* 3. 利用目的 */}
      <LegalSection title={s.purpose.title}>
        <LegalList items={s.purpose.items} />
      </LegalSection>

      {/* 4. データの保存期間 */}
      <LegalSection title={s.retention.title}>
        <LegalSubSection title={s.retention.server.title}>
          <LegalTable headers={s.retention.server.headers} rows={s.retention.server.rows} />
        </LegalSubSection>

        <LegalSubSection title={s.retention.browser.title}>
          <LegalTable headers={s.retention.browser.headers} rows={s.retention.browser.rows} />
        </LegalSubSection>

        <p className="mt-2 text-text-muted">{s.retention.note}</p>
      </LegalSection>

      {/* 5. 第三者サービスの利用 */}
      <LegalSection title={s.thirdParty.title}>
        <p>{s.thirdParty.intro}</p>
        <LegalList items={s.thirdParty.services} />
        <p className="mt-2">
          {s.thirdParty.turnstileNotice}{' '}
          <a href="https://www.cloudflare.com/turnstile-privacy-policy/" target="_blank" rel="noopener noreferrer">
            Cloudflare Turnstile Privacy Addendum
          </a>
        </p>
        <p className="mt-2 text-text-muted">{s.thirdParty.note}</p>
      </LegalSection>

      {/* 6. 改定 */}
      <LegalSection title={s.amendment.title}>
        <p>{s.amendment.content}</p>
      </LegalSection>
    </LegalPageLayout>
  );
}
