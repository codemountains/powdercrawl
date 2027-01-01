import { type Locale, link, type Page, translator } from '../model';

export function privacyPage(lang: Locale): Page {
  const t = translator(lang);
  return {
    title: t('プライバシーポリシー', 'Privacy Policy'),
    description: t(
      'Powdercrawl のWebサイトとMCPツールが扱う情報と、その利用目的です。2026年12月1日制定、2026年12月11日改定。予報の照会に関する項目は予報の提供開始日から適用します。',
      'What information the Powdercrawl website and MCP tools handle, and why. Adopted December 1, 2026, and revised December 11, 2026. The provisions on forecast queries apply from the launch of forecasts.',
    ),
    sections: [
      {
        heading: t('この方針について', 'About this policy'),
        paragraphs: [
          t(
            'codemountains は、Powdercrawl のWebサイトとMCPツールを運営しています。どちらも登録不要で、氏名やメールアドレスを入力せずに観測値や予報を調べられます。',
            'codemountains operates the Powdercrawl website and MCP tools. You can use both to look up observations and forecasts without creating an account or providing your name or email address.',
          ),
          t(
            'この方針は日本語版を正本とし、英語版は参考訳です。内容に相違がある場合は日本語版が優先します。',
            'The Japanese version of this policy is the official text. The English version is a translation for reference, and the Japanese version prevails if they differ.',
          ),
        ],
      },
      {
        heading: t('観測所の検索と位置情報', 'Station searches and location'),
        paragraphs: [
          t(
            '衛星積雪域の照会では、選んだ地点の座標を Powdercrawl に送ります。共有する地図のURLにも座標が含まれます。NASA に照会地点を送ることはありません。',
            'Satellite snow cover queries send the selected coordinates to Powdercrawl. Shared map URLs include these coordinates. Powdercrawl does not send them to NASA.',
          ),
          t(
            'トップページの検索候補は、ブラウザが観測所の索引を読み込んで絞り込みます。候補を選ぶとその観測所のページが開きます。検索フォームを送信すると、検索語がURLに含まれ、Powdercrawl に届きます。',
            'Your browser loads a station index to suggest matches as you type on the homepage. Selecting a suggestion opens the station page. Submitting the search form sends the search term to Powdercrawl as part of the URL.',
          ),
          t(
            '周辺検索では、指定した緯度・経度と半径を使って観測所を探します。Powdercrawl は端末の現在地を自動取得しません。ただし、実行ログには、IPアドレスから推定されるおおよその所在地が含まれます。周辺検索のページのURLや、MCPツールが返す同じページへの引用リンクには指定した座標が含まれ、リンクを共有した相手にも伝わります。検索には目的地のおおよその座標を使えます。',
            'Powdercrawl finds nearby stations using the coordinates and radius you supply. It does not automatically obtain your device location, although execution logs include an approximate location inferred from your IP address. The nearby search URL, including the citation link returned by the MCP tool, contains your coordinates. Anyone you share the link with can see them. Approximate coordinates for your destination are enough.',
          ),
        ],
      },
      {
        id: 'forecast',
        heading: t('予報の照会と位置情報', 'Forecast queries and location'),
        paragraphs: [
          t(
            '地点予報の取得時に、Powdercrawl は指定された緯度・経度、標高（指定時）、予報日数、モデル、気象項目をスイスの OpenMeteo GmbH が運営する Open-Meteo に送ります。同じ条件の照会に応じるため、Open-Meteo が返した格子座標と標高を含む予報データを一時的に保存します。この標高は利用者が指定した値の場合があります。',
            'To fetch a point forecast, Powdercrawl sends the coordinates, optional elevation, forecast period, models and weather variables to Open-Meteo, operated by OpenMeteo GmbH in Switzerland. For repeat queries, Powdercrawl temporarily stores the forecast, including the grid coordinates and elevation returned by Open-Meteo. This elevation may be the value you supplied.',
          ),
          t(
            '山やスキー場を選んだ場合は、登録された座標と標高を使い、地点名やIDは Open-Meteo に送りません。予報ページのURLやMCPの引用リンクには、地点IDと上部・麓の選択、または直接入力した座標と標高が含まれます。自宅などの個人的な位置情報は避け、目的地の座標を使ってください。',
            'When you select a mountain or ski resort, Powdercrawl sends its registered coordinates and elevation to Open-Meteo and keeps its name and ID local. Forecast links include the place ID and any upper or base selection, or the coordinates and elevation you entered. Anyone you share a link with can see these details. Use destination coordinates and avoid private locations such as your home.',
          ),
          t(
            '降雪・風の地図には、日本周辺の予報データをあらかじめ取得して使います。地形の表示中は、ブラウザが国土地理院に地図画像をリクエストします。接続元のIPアドレスと表示範囲に対応するタイル番号が国土地理院に伝わります。',
            'Powdercrawl fetches regional forecasts in advance for the snowfall and wind map. When terrain is visible, your browser requests map images from the Geospatial Information Authority of Japan. It receives your IP address and the tile identifiers for the area in view.',
          ),
        ],
        links: [
          link(
            t('Open-Meteo のプライバシーポリシー（英語）', 'Open-Meteo privacy policy'),
            'https://open-meteo.com/en/terms',
          ),
        ],
      },
      {
        heading: t('ChatGPTなどのAIクライアントを使うとき', 'Using ChatGPT or another AI client'),
        paragraphs: [
          t(
            'MCPで照会すると、利用者が選んだAIクライアントから、観測所名や番号、地域、期間、座標などのツール入力が Powdercrawl に届きます。Powdercrawl は観測値や予報を照会し、結果と参照先をそのクライアントに返します。',
            'When you use an MCP tool, your chosen AI client sends Powdercrawl the tool inputs, such as a station name or number, region, period or coordinates. Powdercrawl uses them to look up observations or forecasts and returns the results and source links to that client.',
          ),
          t(
            'Powdercrawl のツールは会話履歴を要求しません。ツール入力に含まれた内容は Powdercrawl に届くため、検索語には氏名や連絡先を含めないでください。クライアント側での会話履歴や検索結果の保存・利用には、提供元のプライバシーポリシーと利用者の設定が適用されます。',
            'Powdercrawl tools do not request your conversation history. Anything included in a tool input reaches Powdercrawl, so please leave names and contact details out of search terms. The client provider’s privacy policy and your settings govern how it stores and uses conversations and tool results.',
          ),
          t(
            'ChatGPTなど一部のクライアントは、ツール入力とあわせて、言語設定、おおよその所在地、匿名化された利用者や会話の識別子などを送信します。Powdercrawl はこれらを使用しません。',
            'Some clients, such as ChatGPT, also send your language setting, approximate location and anonymized user or conversation identifiers with each tool call. Powdercrawl does not use them.',
          ),
        ],
      },
      {
        heading: t('配信、アクセス制限、ログ', 'Hosting, rate limits and logs'),
        paragraphs: [
          t(
            'WebサイトとMCPの配信にはCloudflareを利用します。Powdercrawl は、短時間に集中するアクセスの制限と、利用規約で禁止する利用への対応に、接続元IPアドレスを使います。外部クライアント経由では、そのクライアントのサーバーのIPアドレスになる場合があります。',
            'Cloudflare hosts the website and MCP service. Powdercrawl uses the connecting IP address to limit bursts of requests and to respond to use prohibited by the Terms of Use. When you use an external client, this may be the IP address of the client’s server.',
          ),
          t(
            '障害調査、稼働状況の確認、不正なアクセスや利用規約で禁止する利用への対応に使う実行ログには、アクセス日時、リクエストURL、IPアドレス、ブラウザやクライアントの種類、参照元のページ、IPアドレスから推定されるおおよその所在地、処理結果、処理時間などが含まれます。リクエストURLからは、検索語や周辺検索の座標を含むクエリ文字列を除いて記録します。ただし、参照元のページのURLには、検索語や座標が含まれることがあります。',
            'To investigate errors, monitor the service and respond to unauthorized access or use prohibited by the Terms of Use, Powdercrawl uses execution logs that include request times, URLs, IP addresses, browser or client types, referring pages, approximate locations inferred from IP addresses, outcomes and processing times. Request URLs are recorded without their query strings, which carry search terms and the coordinates used in a nearby search. The URL of a referring page may still include search terms or coordinates.',
          ),
          t(
            'MCPのリクエスト本文のうち実行ログに記録するのは、JSON-RPCのメソッド名と、Powdercrawl のツールを呼び出したときのツール名だけです。ツール入力やクライアントが付加する情報は記録しません。',
            'From MCP request bodies, execution logs record only the JSON-RPC method name and, when a Powdercrawl tool is called, the tool name. Tool inputs and information added by the client are not recorded.',
          ),
          t(
            '観測データベースに利用者別の検索履歴は保存しません。Cloudflare上の実行ログの保存期間は、制定時点の標準設定で7日間です。運営者は稼働状況とエラーを確認するため、同じ範囲の実行ログと処理の内訳（トレース）の写しをGrafana Labsが提供するGrafana Cloudにも送り、14日間保存します。調査のために取り出した記録は、運営者がその目的に必要な期間に限って保管します。',
            'Powdercrawl does not store individual search histories in its observations database. When this policy was adopted, Cloudflare’s default retention period for execution logs was seven days. To monitor the service and its errors, the operator also sends copies of the same execution logs and of processing breakdowns (traces) to Grafana Cloud, provided by Grafana Labs, which keeps them for 14 days. The operator keeps records exported for an investigation only as long as needed for that purpose.',
          ),
          t(
            'MCPツールの利用状況を確認するため、Cloudflareにツール名、実行結果の区分、所要時間を記録します。運営者はGrafanaでツール別の利用件数、成功率、応答時間を確認します。',
            'To monitor MCP tool usage, Powdercrawl records the tool name, outcome category and execution time in Cloudflare. The operator uses Grafana to view call counts, success rates and response times by tool.',
          ),
        ],
        links: [
          link(
            t('Cloudflareのプライバシーポリシー', 'Cloudflare Privacy Policy'),
            t('https://www.cloudflare.com/ja-jp/privacypolicy/', 'https://www.cloudflare.com/privacypolicy/'),
          ),
          link(
            t('Cloudflareのログ保存期間', 'Cloudflare log retention periods'),
            'https://developers.cloudflare.com/observability/pricing/',
          ),
          link(
            t('Grafana Labsのプライバシーポリシー', 'Grafana Labs Privacy Policy'),
            'https://grafana.com/legal/privacy-policy/',
          ),
        ],
      },
      {
        heading: t('広告、Cookie、第三者への提供', 'Advertising, cookies and sharing'),
        paragraphs: [
          t(
            'Powdercrawl は広告を掲載せず、広告や行動分析のためのCookieを使用しません。利用者の情報を販売することはありません。',
            'Powdercrawl does not serve ads, use cookies for advertising or behavioural analytics, or sell user information.',
          ),
          t(
            'サービスの配信と監視、予報の取得、問い合わせメールの受信には、外部の事業者のサービスを利用しています。個人情報保護法その他の法令で認められる場合を除き、運営者が本人の同意なく個人情報を第三者に提供することはありません。',
            'The operator uses external providers to host and monitor the service, fetch forecasts and receive enquiry emails. The operator does not provide personal information to third parties without your consent, except as permitted by the Act on the Protection of Personal Information or other laws.',
          ),
        ],
      },
      {
        id: 'security',
        heading: t('安全管理と運営者', 'Security and the operator'),
        paragraphs: [
          t(
            '問い合わせメールと実行ログを閲覧するためのアカウントは運営者本人だけが使い、他の人に閲覧の権限を与えていません。',
            'The operator alone uses the accounts that give access to enquiry emails and execution logs and has not given anyone else access.',
          ),
          t(
            '問い合わせメールと実行ログは、米国の事業者が提供するサービスに保管されます。保存先のサーバーは米国を含む複数の国にある可能性があり、運営者が保存先の国を選べないため、所在国を特定できません。米国の個人情報保護制度は、個人情報保護委員会の資料で確認できます。',
            'Enquiry emails and execution logs are stored with services provided by companies based in the United States. Their servers may be in several countries, including the United States. Because the operator cannot choose where the data is stored, it cannot identify those countries. The Personal Information Protection Commission of Japan publishes information on data protection law in the United States.',
          ),
          t(
            'codemountains は運営者個人の屋号です。運営者の氏名と住所は、お問い合わせ窓口へのご請求に応じて遅滞なく回答します。',
            'codemountains is the trade name of the individual who operates Powdercrawl. The operator will provide their name and address without delay on request through the contact address below.',
          ),
        ],
        links: [
          link(
            t(
              '個人情報保護委員会「外国制度（アメリカ合衆国）」',
              'Personal Information Protection Commission: United States (in Japanese)',
            ),
            'https://www.ppc.go.jp/enforcement/infoprovision/laws/offshore_report_america/',
          ),
        ],
      },
      {
        id: 'contact',
        heading: t('お問い合わせとご本人からの請求', 'Contact and privacy requests'),
        paragraphs: [
          t(
            'Powdercrawl の使い方やChatGPTからの接続についてのご質問、データの誤りのご連絡は、下記のメールアドレスで受け付けています。',
            'Email us at the address below for help using Powdercrawl or connecting it to ChatGPT, or to report an error in the data.',
          ),
          t(
            '情報の取り扱いに関するご質問や苦情、ご自身の個人情報についての開示、訂正、削除、利用停止などのご請求は、運営者 codemountains の窓口へメールでお送りください。対象の情報とご希望の対応をお知らせください。運営者は、送信元メールアドレスとメールの内容を、返信とご依頼への対応に使用します。',
            'For privacy questions or complaints, or to request access, correction, deletion or suspension of the use of your personal information, email codemountains at the address below. Please tell us which information your request concerns and what you would like us to do. We use your email address and message to reply and handle your request.',
          ),
          t(
            '以前にお送りいただいたメールに関するご請求は、同じメールアドレスから送信してください。ご本人であることを確認するため、追加の情報をお願いすることがあります。ご請求に手数料はかかりません。',
            'If your request concerns an email you sent us, please send it from the same address. We may ask for more information to confirm your identity. There is no fee for a request.',
          ),
        ],
        links: [link('contact@powdercrawl.com', 'mailto:contact@powdercrawl.com')],
      },
      {
        heading: t('この方針の改定', 'Changes to this policy'),
        paragraphs: [
          t(
            'この方針を改定する際は、このページに変更内容と適用日を掲載します。',
            'When this policy changes, Powdercrawl will publish the changes and their effective date on this page.',
          ),
          t(
            '降雪・風の地図の提供開始日から、地形の表示時に国土地理院に送られる情報について追加します。',
            'From the launch of the snowfall and wind map, this policy covers information sent to the Geospatial Information Authority of Japan for terrain images.',
          ),
          t(
            '予報の提供開始日から、Open-Meteo への座標・標高などの送信、一時保存、引用リンクへの位置情報の記載について追加します。',
            'From the launch of forecasts, this policy covers the location details sent to Open-Meteo, temporary forecast storage and the location shown in citation links.',
          ),
          t(
            '2026年12月11日改定: 実行ログのリクエストURLからクエリ文字列を除くこと、MCPのメソッド名とツール名を記録すること、実行ログとトレースの写しをGrafana Cloudに14日間保存することを追記しました。',
            'Revised December 11, 2026: Request URLs in execution logs no longer include query strings, MCP method and tool names are recorded, and copies of execution logs and traces are kept in Grafana Cloud for 14 days.',
          ),
        ],
      },
    ],
  };
}
