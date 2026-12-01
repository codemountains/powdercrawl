import { jma } from '@powdercrawl/snow-data/jma/source'
import { link, localPath, type Locale, type Page, type Section } from './model'

export function termsPage(lang: Locale): Page {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en

  const sections: Section[] = [
    {
      id: 'scope',
      heading: t('利用規約が適用されるサービス', 'Services covered by these terms'),
      paragraphs: [t(
        'codemountainsが運営するPowdercrawlは、日本各地の積雪深や降雪量を無料・登録不要で調べられるサービスです。本規約は、Webサイト（HTML・Markdown）の閲覧とMCPツールによる照会に適用します。ChatGPTなどを通じて照会する場合、そのクライアントの利用には提供元の利用条件も適用されます。',
        'Powdercrawl is a free service operated by codemountains for looking up snow depth and snowfall across Japan. No registration is required. These terms cover the website (HTML and Markdown) and queries made with the MCP tools. If you connect through ChatGPT or another client, the provider’s terms also apply to your use of that client.',
      )],
      links: [link(t('プライバシーポリシー', 'Privacy Policy'), localPath('/privacy', lang))],
    },
    {
      id: 'sources',
      heading: t('気象庁の公表値とPowdercrawlの計算', 'JMA observations and Powdercrawl calculations'),
      paragraphs: [t(
        '観測所の積雪深や過去24時間の降雪量には、気象庁が公表した観測値と集計値を使います。たとえば、ある観測所の積雪深が3日前から何cm変わったかを計算するのはPowdercrawlです。降雪量ランキングも、気象庁の公表値をもとにPowdercrawlが作成します。各指標の出典、計算方法、欠測時の扱いは「指標と品質」で確認できます。',
        'Station snow depth and 24-hour snowfall come from observations and totals published by the Japan Meteorological Agency (JMA). Powdercrawl calculates, for example, how much the snow depth at a station has changed since three days earlier. It also ranks stations by snowfall using published JMA figures. The metrics and quality guide explains the source of each figure, how it is calculated and how missing observations are handled.',
      )],
      links: [
        link(t('気象庁「最新の気象データ」', 'JMA observation data'), jma),
        link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/'),
        link(t('指標と品質', 'Metrics and quality'), localPath('/methodology', lang)),
      ],
    },
    {
      id: 'reuse',
      heading: t('数値の再利用と出典の示し方', 'Reusing figures and crediting sources'),
      paragraphs: [t(
        '観測値などの数値データは、商用を含め自由に利用できます。記事やAIの回答で観測値を紹介する際は、観測所名、観測時刻、単位を添えると読み手が数値を確かめられます。降雪量ランキングなら「気象庁の過去24時間降雪量をもとにPowdercrawlが集計」と記し、集計の基準時刻と参照したランキングページのURLを添える方法があります。',
        'You may freely reuse numerical data such as station readings, including for commercial purposes. In an article or an AI response, giving the station name, observation time and unit helps readers verify a figure. For example, credit a ranking as “Ranked by Powdercrawl using JMA’s 24-hour snowfall totals” and include the time the reporting period ended and the URL of the ranking.',
      ), t(
        '気象庁の解説文など著作権で保護される資料を使う場合は、気象庁の利用規約に従い、出典名と元のページのURLを示してください。編集・加工した場合は、その旨と加工者を明記し、気象庁が加工結果を公表したと誤解される表示は避けてください。',
        'When reusing copyrighted JMA material, such as explanatory text, follow the JMA terms and give the source name and the URL of the original page. If you edit or adapt the material, identify it as edited, name the person or organization responsible and avoid presenting the edited version as an official JMA publication.',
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
      heading: t('観測値の限界と現地での判断', 'Limits of observations and decisions in the field'),
      paragraphs: [t(
        '観測値は各観測所の観測時刻の状況を示します。データには欠測、配信の遅れ、後日の訂正があり、運営者はその正確性、完全性、最新性を保証しません。観測所と山頂や滑走斜面では積もり方や雪質が異なります。Powdercrawlの提供範囲には、気象予報、雪崩リスクの評価、滑走の安全性の判定、スキー場やリフトの営業案内は含まれません。',
        'Each reading describes conditions at the station at the observation time. Data can be missing, delayed or later corrected. The operator does not guarantee its accuracy, completeness or timeliness. Snow accumulation and quality can differ between a station, a summit and a slope. Powdercrawl does not provide weather forecasts, assess avalanche risk or slope safety, or report whether a resort or lift is open.',
      ), t(
        'AIクライアントが提示する解釈や滑走先の提案は、そのクライアントが生成します。元の観測所名、時刻、品質表示を確かめてください。行き先や滑走の可否を決める際には、最新の予報・警報、現地の雪崩情報、施設の営業案内と実際の状況を確認してください。',
        'Your AI client generates its own interpretations and suggestions about where to ski or ride. Check the station, time and quality information for the original readings. Before choosing a destination or deciding whether to ski or ride, check current forecasts and warnings, local avalanche information, resort notices and conditions on site.',
      ), t(
        '本規約は、消費者契約法その他の適用法令により運営者が負う、免除または制限できない責任に影響しません。',
        'The operator remains responsible for any liability that cannot be excluded or limited under Japan’s Consumer Contract Act or other applicable law.',
      )],
    },
    {
      id: 'access',
      heading: t('自動アクセスと利用制限', 'Automated access and rate limits'),
      paragraphs: [t(
        'AIクライアントやプログラムからも照会できます。他の利用者のアクセスを妨げるほど大量のリクエストを送ることや、アクセス制限を回避することは禁止します。過剰な負荷を防ぐため、運営者はリクエストの頻度を制限します。HTTP 429が返った場合は、応答のRetry-Afterヘッダーで指定された時間を待ってから再度照会してください。',
        'AI clients and other programs may query the service. You must not send requests at a volume that disrupts access for other users or bypass access limits. The operator limits request rates to prevent overload. If you receive HTTP 429, wait for the interval in the Retry-After response header before trying again.',
      )],
    },
    {
      id: 'changes',
      heading: t('配信の中断と規約の改定', 'Service interruptions and changes to these terms'),
      paragraphs: [t(
        '保守、障害、気象庁の配信中断などにより、更新が遅れたり、観測データの配信やMCPツールを一時停止したりする場合があります。本規約を改定する際は、変更内容と適用開始日を事前にこのページでお知らせします。',
        'Maintenance, outages or interruptions to the JMA feed can delay updates or temporarily interrupt data delivery or access to the MCP tools. When the operator revises these terms, it will publish the changes and their effective date on this page in advance.',
      )],
    },
    {
      id: 'governing-law',
      heading: t('準拠法とお問い合わせ', 'Governing law and contact'),
      paragraphs: [t(
        '本規約は日本法に準拠します。規約の内容に関するご質問や観測データの誤りのご連絡は、お問い合わせ窓口へお寄せください。',
        'These terms are governed by the laws of Japan. Please use the contact details below for questions about the terms or to report a possible error in the observation data.',
      )],
      links: [link(t('お問い合わせ窓口', 'Contact the operator'), localPath('/privacy#contact', lang))],
    },
  ]
  return {
    title: t('利用規約', 'Terms of Use'),
    description: t('2026年12月1日制定', 'Adopted December 1, 2026'),
    sections,
  }
}
