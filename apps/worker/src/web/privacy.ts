import { link, type Locale, type Page } from './model'

export function privacyPage(lang: Locale, updatedDate: string): Page {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  return {
    title: t('プライバシーポリシー', 'Privacy Policy'),
    description: t(`2026年12月1日制定。最終更新日 ${updatedDate}`, `Adopted December 1, 2026. Last updated ${updatedDate}.`),
    sections: [
      {
        heading: t('この方針について', 'About this policy'),
        paragraphs: [
          t('codemountainsは、PowdercrawlのWebサイトとMCPツールを運営しています。どちらも登録不要で、氏名やメールアドレスを入力せずに観測データを調べられます。',
            'codemountains operates the Powdercrawl website and MCP tools. You can use both to look up observations without creating an account or providing your name or email address.'),
        ],
      },
      {
        heading: t('観測所の検索と位置情報', 'Station searches and location'),
        paragraphs: [
          t('トップページの検索候補は、ブラウザが観測所の索引を読み込んで絞り込みます。候補を選ぶとその観測所のページが開きます。検索フォームを送信すると、検索語がURLに含まれ、Powdercrawlに届きます。',
            'Your browser loads a station index to suggest matches as you type on the homepage. Selecting a suggestion opens the station page. Submitting the search form sends the search term to Powdercrawl as part of the URL.'),
          t('周辺検索では、指定した緯度・経度と半径を使って観測所を探します。Powdercrawlは端末の現在地を自動取得しません。周辺検索のページのURLや、MCPツールが返す同じページへの引用リンクには指定した座標が含まれ、リンクを共有した相手にも伝わります。検索には目的地のおおよその座標を使えます。',
            'Powdercrawl finds nearby stations using the coordinates and radius you supply. It does not automatically obtain your device location. The nearby search URL, including the citation link returned by the MCP tool, contains your coordinates. Anyone you share the link with can see them. Approximate coordinates for your destination are enough.'),
        ],
      },
      {
        heading: t('ChatGPTなどのAIクライアントを使うとき', 'Using ChatGPT or another AI client'),
        paragraphs: [
          t('MCPで照会すると、利用者が選んだAIクライアントから、観測所名や番号、地域、期間、座標などのツール入力がPowdercrawlに届きます。Powdercrawlは公開観測データを検索し、結果と参照先をそのクライアントに返します。',
            'When you use an MCP tool, your chosen AI client sends Powdercrawl the tool inputs, such as a station name or number, region, period or coordinates. Powdercrawl uses them to look up public observations and returns the results and source links to that client.'),
          t('Powdercrawlのツールは会話履歴を要求しません。ツール入力に含まれた内容はPowdercrawlに届くため、検索語には氏名や連絡先を含めないでください。クライアント側での会話履歴や検索結果の保存・利用には、提供元のプライバシーポリシーと利用者の設定が適用されます。',
            'Powdercrawl tools do not request your conversation history. Anything included in a tool input reaches Powdercrawl, so please leave names and contact details out of search terms. The client provider’s privacy policy and your settings govern how it stores and uses conversations and tool results.'),
        ],
      },
      {
        heading: t('配信、アクセス制限、ログ', 'Hosting, rate limits and logs'),
        paragraphs: [
          t('WebサイトとMCPの配信にはCloudflareを利用します。Powdercrawlは、短時間に集中するアクセスを制限するために接続元IPアドレスを使います。外部クライアント経由では、そのクライアントのサーバーのIPアドレスになる場合があります。',
            'Cloudflare hosts the website and MCP service. Powdercrawl uses the connecting IP address to limit bursts of requests. When you use an external client, this may be the IP address of the client’s server.'),
          t('障害調査と稼働状況の確認に使う実行ログには、アクセス日時、リクエストURL、処理結果などが含まれます。Webで検索したときのURLには、検索語や周辺検索の座標が含まれることがあります。',
            'To investigate errors and monitor the service, Powdercrawl uses execution logs that include request times, URLs and outcomes. Web request URLs may include search terms or the coordinates used in a nearby search.'),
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
          t('Powdercrawlは広告を掲載せず、広告や行動分析のためのCookieを使用しません。利用者の情報を販売することはありません。',
            'Powdercrawl does not serve ads, use cookies for advertising or behavioural analytics, or sell user information.'),
          t('運営者は、サービスの配信と問い合わせメールの処理を外部の事業者に委託します。委託先は、それぞれの業務に必要な範囲で情報を取り扱います。法令に基づく場合を除き、運営者が本人の同意なく個人情報を第三者に提供することはありません。',
            'The operator uses service providers for hosting and handling enquiries. These providers process the information needed for those tasks. The operator shares personal information with other third parties only with your consent or as provided by law.'),
        ],
      },
      {
        id: 'contact',
        heading: t('お問い合わせとご本人からの請求', 'Contact and privacy requests'),
        paragraphs: [
          t('情報の取り扱いに関するご質問や、ご自身の個人情報についての開示、訂正、削除、利用停止などのご請求は、運営者codemountainsの窓口へメールでお送りください。対象の情報とご希望の対応をお知らせください。運営者は、送信元メールアドレスとメールの内容を、返信とご依頼への対応に使用します。',
            'For privacy questions or to request access, correction, deletion or suspension of the use of your personal information, email codemountains at the address below. Please tell us which information your request concerns and what you would like us to do. We use your email address and message to reply and handle your request.'),
        ],
        links: [link('contact@powdercrawl.com', 'mailto:contact@powdercrawl.com')],
      },
      {
        heading: t('この方針の改定', 'Changes to this policy'),
        paragraphs: [t('今回の更新では、周辺検索のリンクで共有される座標、AIクライアントとの情報のやり取り、個人情報に関する請求方法を詳しく説明しました。今後も、このページに変更内容と適用日を掲載します。',
          'This update explains which coordinates a nearby search link shares, what information passes between Powdercrawl and an AI client, and how to make a privacy request. Future changes and their effective dates will be published on this page.')],
      },
    ],
  }
}
