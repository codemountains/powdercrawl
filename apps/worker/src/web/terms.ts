import { jma } from '@powdercrawl/snow-data/jma/source'
import { link, localPath, type Locale, type Page } from './model'

export function termsPage(lang: Locale): Page {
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
