import { anchor, escapeHtml } from './html'
import { link, localPath, rankingPath, type HomeContent, type Locale } from './model'

export function homeFaqContent(lang: Locale): HomeContent['faq'] {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const localLink = (ja: string, en: string, path: string) => link(t(ja, en), localPath(path, lang))
  return {
    heading: 'FAQ',
    groups: [
      {
        title: 'Overview',
        items: [
          {
            question: t('Powdercrawl とは？', 'What is Powdercrawl?'),
            answer: t('日本のどこで、どれだけ雪が降ったかを調べられるサービスです。気象庁の観測データをもとに、白馬など気になる地点の積雪深を確認したり、各地の降雪量を比べたりできます。', 'Powdercrawl helps you find out where it has snowed in Japan and how much fell. Use Japan Meteorological Agency observations to check snow depth in places like Hakuba or compare snowfall across stations.'),
            link: localLink('観測所一覧', 'Station directory', '/stations'),
          },
          {
            question: t('AI-Ready Snow Data とは？', 'What is AI-Ready Snow Data?'),
            answer: t('AI が「どこで、いつ、何を測ったか」を読み取れるように整えたデータです。Powdercrawl では積雪深や降雪量に観測所・観測時刻・単位・データソースを添え、MCP と Markdown で提供しています。', 'AI-ready snow data tells an AI assistant what was measured, where and when. Powdercrawl provides snow depth and snowfall readings via MCP and in Markdown, with the station, observation time, unit and source.'),
          },
        ],
      },
      {
        title: 'Getting Started',
        items: [
          {
            question: t('ChatGPT で白馬の雪を調べるには？', 'How can I check snowfall in Hakuba with ChatGPT?'),
            answer: t('MCP接続ガイドに沿ってChatGPTにPowdercrawlを接続します。その後は「白馬では過去6時間に何cm降った？」のように、場所と期間を指定して聞いてみてください。', 'Follow the MCP guide to connect Powdercrawl to ChatGPT. Then ask about a place and a time period, for example, “How much snow fell in Hakuba in the past 6 hours?”'),
            link: localLink('MCP接続ガイド', 'MCP connection guide', '/docs/mcp'),
          },
          {
            question: t('無料で使えますか？', 'Is Powdercrawl free to use?'),
            answer: t(
              'はい。Powdercrawlは無料で、登録も不要です。Webサイトでも、ChatGPTなどの対応AIサービスからでも、各地の積雪深や降雪量を調べられます。AIサービス自体の利用料金は、お使いのプランによります。',
              'Yes. Powdercrawl is free to use and requires no registration. You can look up snow depth and snowfall across Japan on our website or through a compatible AI service such as ChatGPT. What you pay for the AI service depends on your plan.',
            ),
            link: localLink('過去24時間の降雪量ランキング', '24-hour snowfall ranking', rankingPath),
          },
        ],
      },
      {
        title: 'Snow Data',
        items: [
          {
            question: t('「積雪深」と「降雪量」はどう違いますか？', 'What’s the difference between snow depth and snowfall?'),
            answer: t('積雪深は、観測した時点で地面に積もっている雪の深さです。降雪量は、過去6時間や24時間など、一定の時間に新しく降った雪の量です。', 'Snow depth is the depth of snow on the ground at the time of observation. Snowfall is the amount of new snow that fell over a period such as the past 6 or 24 hours.'),
          },
          {
            question: t('どこのデータを使っていますか？ 更新はいつですか？', 'Where does the data come from, and how often is it updated?'),
            answer: t('気象庁の観測データを使っています。積雪深と降雪量は原則1時間ごとに取得します。観測所のページで、それぞれの値がいつ観測されたかを確認できます。', 'The data comes from the Japan Meteorological Agency. We normally fetch snow depth and snowfall readings every hour. Each station page shows when the readings were taken.'),
          },
        ],
      },
    ],
  }
}

export function renderHomeFaq(faq: HomeContent['faq']) {
  const groups = faq.groups.map(group => {
    const items = group.items.map(item => `<details>
      <summary>${escapeHtml(item.question)}</summary>
      <p>${escapeHtml(item.answer)}${item.link ? ' ' + anchor(item.link) : ''}</p>
    </details>`).join('')
    return `<div class="faq-group"><h3 lang="en">${escapeHtml(group.title)}</h3><div class="faq-items">${items}</div></div>`
  }).join('')
  return `<section class="home-faq" aria-labelledby="faq-heading"><h2 id="faq-heading">${escapeHtml(faq.heading)}</h2>${groups}</section>`
}
