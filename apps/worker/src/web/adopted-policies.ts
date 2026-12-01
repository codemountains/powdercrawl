// The texts in force before the first revision was announced.
import { jma } from '@powdercrawl/snow-data/jma/source'
import { link, localPath, type Locale, type Page } from './model'

export function adoptedTerms(lang: Locale): Page {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en

  return {
    title: t('利用規約', 'Terms of Use'),
    description: t('2026年12月1日制定', 'Adopted December 1, 2026'),
    sections: [
      {
        id: 'scope',
        heading: t('適用範囲', 'Scope'),
        paragraphs: [t(
          '本規約は、codemountainsが運営するPowdercrawlのWebサイト（HTML・Markdown）とMCPツールの利用に適用します。ChatGPTなどの外部クライアントを通じた照会も含みます。Powdercrawlは登録不要で無料です。外部クライアントの利用には、各提供者の利用条件が適用されます。',
          'These terms apply to the Powdercrawl website (HTML and Markdown) and MCP tools operated by codemountains, including queries made through external clients such as ChatGPT. Powdercrawl is free to use and requires no account. Each external client has its own terms of use.',
        )],
        links: [link(t('プライバシーポリシー', 'Privacy Policy'), localPath('/privacy', lang))],
      },
      {
        id: 'sources',
        heading: t('観測データの出典と加工', 'Data sources and processing'),
        paragraphs: [t(
          '気象庁の「最新の気象データ」と「アメダス」を出典としています。Powdercrawlが観測値を整理し、積雪深の変化を計算し、観測所別の履歴や降雪量ランキングを作成しています。',
          'Observations come from the Japan Meteorological Agency (JMA), including its AMeDAS network. Powdercrawl organizes the observations, calculates changes in snow depth and compiles station histories and snowfall rankings.',
        )],
        links: [
          link(t('気象庁「最新の気象データ」', 'JMA observation data'), jma),
          link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/'),
          link(t('指標と品質', 'Metrics and quality'), localPath('/methodology', lang)),
        ],
      },
      {
        id: 'reuse',
        heading: t('データの再利用', 'Reusing the data'),
        paragraphs: [t(
          '観測値などの数値データは自由に利用できます。気象庁の著作物を再利用するときは、気象庁が示す利用条件に従い、出典名と元のページのURLを記載してください。編集・加工した場合はその内容と加工者を明記し、気象庁が加工結果を作成したと誤解される表示は避けてください。',
          'Numerical data such as observation values may be freely reused. When reusing JMA material protected by copyright, follow JMA’s terms and cite the source name and page URL. If you edit the material, identify the changes and who made them. Avoid presenting the edited work as an official JMA product.',
        ), t(
          'たとえばランキングを紹介するときは、「気象庁の降雪量データをもとにPowdercrawlが順位を集計」と添え、対象期間と参照したランキングページを示すと、読み手が数値を確認できます。',
          'For example, when sharing a ranking, credit Powdercrawl for ranking the stations using JMA snowfall data. Include the reporting period and a link to the ranking so readers can check the figures.',
        )],
        links: [
          link(t('気象庁ホームページの利用規約', 'JMA website terms of use'),
            t('https://www.jma.go.jp/jma/kishou/info/coment.html', 'https://www.jma.go.jp/jma/en/copyright.html')),
          link(t('公共データ利用規約（第1.0版）', 'Public Data License (Version 1.0)'),
            t('https://www.digital.go.jp/resources/open_data/public_data_license_v1.0', 'https://www.digital.go.jp/en/resources/open_data/public_data_license_v1.0')),
        ],
      },
      {
        id: 'safety',
        heading: t('観測値と現地での判断', 'Observations and decisions in the field'),
        paragraphs: [t(
          '値は観測所で記録した時点の状況を示し、欠測・遅延・訂正が生じることがあります。Powdercrawlは気象予報や雪崩リスクの判定を提供しません。山頂や斜面の雪質、滑走の安全性、スキー場やリフトの営業状況は、観測所の数値だけでは判断できません。',
          'Each reading describes conditions at a station at the time of observation. Readings may be missing, delayed or corrected. Powdercrawl provides no weather forecasts or avalanche assessments. Station readings alone cannot establish summit or slope conditions, safe travel, or whether a resort or lift is open.',
        ), t(
          '行き先や滑走の可否を決める前に、最新の気象情報、現地の案内、実際の状況を確認してください。AIクライアントによる分析や提案を使う場合も、元の観測値と時刻を確認してください。',
          'Before deciding where or whether to ski or ride, check current weather information, local advisories and conditions on site. If you use analysis or suggestions from an AI client, check the original readings and observation times.',
        )],
      },
      {
        id: 'access',
        heading: t('アクセスと利用制限', 'Access and rate limits'),
        paragraphs: [t(
          'ほかの利用者によるアクセスを妨げる大量のリクエストや、アクセス制限を回避する行為はお控えください。過剰な負荷を防ぐため、Powdercrawlはリクエストの頻度を制限します。制限を受けた場合は、応答で指定された時間を空けてから再度照会してください。',
          'Do not send requests at a volume that interferes with other users or bypass access limits. Powdercrawl limits request rates to prevent overload. If a request is rate-limited, wait for the interval indicated in the response before retrying.',
        )],
      },
      {
        id: 'changes',
        heading: t('配信の中断と規約の改定', 'Service interruptions and changes to these terms'),
        paragraphs: [t(
          '保守、障害、気象庁の配信状況により、データの更新や提供を一時中断することがあります。本規約を改定する場合は、変更内容と適用開始日を事前にこのページでお知らせします。',
          'Maintenance, outages or interruptions to the JMA feed may temporarily suspend data updates or access. If Powdercrawl revises these terms, it will publish the changes and their effective date on this page in advance.',
        )],
      },
    ],
  }
}

export function adoptedPrivacy(lang: Locale): Page {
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
          t('情報の取り扱いに関するご質問や、ご自身の個人情報の開示・訂正・削除のご相談は、下記の窓口へメールでお送りください。運営者はメールアドレスとご相談の内容を、返信とご依頼への対応に使用します。',
            'Email the address below with privacy questions or requests to access, correct or delete your personal information. The operator uses your email address and the information you provide to reply and handle your request.'),
          t('この方針を改定する際は、このページに変更内容と適用日を掲載します。',
            'When this policy changes, Powdercrawl will publish the changes and their effective date on this page.'),
        ],
        links: [link('contact@powdercrawl.com', 'mailto:contact@powdercrawl.com')],
      },
    ],
  }
}
