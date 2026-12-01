import { link, type Locale, type Page } from './model'

export function privacyPage(lang: Locale): Page {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  return {
    title: t('プライバシーポリシー', 'Privacy Policy'),
    description: t('2026年12月1日制定', 'Adopted December 1, 2026'),
    sections: [
      {
        heading: t('観測所の検索と位置情報', 'Station searches and location'),
        paragraphs: [
          t('PowdercrawlのWebサイトとMCPツールは登録不要です。観測データを調べるために氏名やメールアドレスを入力する必要はありません。トップページの検索候補はブラウザ内で絞り込みます。検索フォームを送信すると、検索語がURLに含まれます。',
            'You can use the Powdercrawl website and MCP tools without registering or providing a name or email address. Your browser finds station suggestions as you type on the homepage. When you submit the search form, the search term becomes part of the URL.'),
          t('周辺の観測所を探す際は、指定された緯度・経度と検索半径を使って、近い観測所を距離順に返します。端末の現在地を自動取得することはありません。目的地のおおよその座標でも検索できます。',
            'For nearby searches, Powdercrawl uses the supplied coordinates and search radius to return stations in order of distance. It does not automatically obtain your device location. Approximate coordinates for your destination are sufficient.'),
        ],
      },
      {
        heading: t('ChatGPTなどのAIクライアントを使うとき', 'Using ChatGPT or another AI client'),
        paragraphs: [
          t('MCPで接続すると、クライアントは観測所名や番号、地域、期間、座標など、選んだツールの検索条件をPowdercrawlに送ります。Powdercrawlはその条件で公開観測データを検索し、結果をクライアントに返します。検索条件には個人情報を含めないでください。',
            'When you connect via MCP, the client sends Powdercrawl the inputs for the selected tool, such as a station name or number, region, time period or coordinates. Powdercrawl uses them to look up public observations and returns the results to the client. Please leave personal details out of these inputs.'),
          t('会話の履歴やツールの実行結果をクライアントがどのように保存・利用するかは、その提供元のプライバシーポリシーと利用者の設定に従います。',
            'The client provider’s privacy policy and your settings govern how the client stores and uses conversations and tool results.'),
        ],
      },
      {
        heading: t('配信、アクセス制限、ログ', 'Hosting, rate limits and logs'),
        paragraphs: [
          t('PowdercrawlはCloudflareを使ってWebサイトとMCPを配信し、接続元IPアドレスを使って短時間に集中するリクエストを制限します。障害調査と稼働状況の把握に使う実行ログには、アクセス日時、リクエストURL、処理結果などが含まれます。Webで指定した検索条件がURLに含まれる場合があります。',
            'Cloudflare hosts the website and MCP service. Powdercrawl uses the connecting IP address to limit bursts of requests. To diagnose errors and monitor the service, Powdercrawl uses logs that include request times, URLs and outcomes. Web request URLs can include search criteria.'),
          t('観測データベースに利用者別の検索履歴は保存しません。Cloudflare上の実行ログの保存期間は、制定時点の標準設定で7日間です。調査のために取り出した記録は、運営者がその目的に必要な期間に限って保管します。',
            'Powdercrawl does not store individual search histories in its observations database. When this policy was adopted, Cloudflare’s default retention period for execution logs was seven days. The operator keeps records exported for an investigation only as long as needed for that purpose.'),
        ],
        links: [
          link(t('Cloudflareのプライバシーポリシー', 'Cloudflare Privacy Policy'),
            t('https://www.cloudflare.com/ja-jp/privacypolicy/', 'https://www.cloudflare.com/privacypolicy/')),
          link(t('Cloudflareのログ保存期間', 'Cloudflare log retention periods'), 'https://developers.cloudflare.com/observability/pricing/'),
        ],
      },
      {
        heading: t('広告、Cookie、第三者への提供', 'Advertising, cookies and sharing'),
        paragraphs: [
          t('Powdercrawlは広告を掲載せず、広告や行動分析のためのCookieも使用しません。利用者の情報を販売することはありません。サービス配信や問い合わせメールの処理の委託、利用者が選んだクライアントへの応答、法令に基づく場合を除き、本人の同意なく個人情報を第三者に提供しません。',
            'Powdercrawl does not serve ads, use cookies for advertising or behavioural analytics, or sell user information. Apart from using service providers for hosting and email, responding to your chosen client and disclosures required by law, Powdercrawl does not share personal information with third parties without your consent.'),
        ],
      },
      {
        id: 'contact',
        heading: t('お問い合わせと改定', 'Contact and policy updates'),
        paragraphs: [
          t('情報の取り扱いに関するご質問や、ご自身の個人情報の開示・訂正・削除のご相談は、下記の窓口へメールでお送りください。Cloudflareがメールを受け取り、運営者のGmail（Google）に転送します。運営者はメールアドレスとご相談の内容を、返信とご依頼への対応に使用します。',
            'Email the address below with privacy questions or requests to access, correct or delete your personal information. Cloudflare forwards your message to the operator’s Gmail inbox, hosted by Google. The operator uses your email address and the information you provide to reply and handle your request.'),
          t('この方針を改定する際は、このページに変更内容と適用日を掲載します。',
            'When this policy changes, Powdercrawl will publish the changes and their effective date on this page.'),
        ],
        links: [link('contact@powdercrawl.com', 'mailto:contact@powdercrawl.com')],
      },
    ],
  }
}
