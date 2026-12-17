import { type HomeContent, type Locale, link, localPath, rankingPath, translator } from '../model';
import { anchor, escapeHtml } from '../render/html';

export function homeFaqContent(lang: Locale): HomeContent['faq'] {
  const t = translator(lang);
  const localLink = (ja: string, en: string, path: string) => link(t(ja, en), localPath(path, lang));
  const methodology = localLink('指標と品質', 'Metrics and quality', '/methodology');
  return {
    heading: 'FAQ',
    groups: [
      {
        title: 'Overview',
        items: [
          {
            question: t('Powdercrawl とは何ですか？', 'What is Powdercrawl?'),
            answer: t(
              '日本全国の積雪深と降雪量を、気象庁の観測データ（アメダス）から調べられる無料サービスです。スキーやスノーボードの行き先を決める前に、白馬や関山（妙高）など気になる地点に今どれだけ積もっているか、どこで新雪が多く降ったかを確認できます。',
              'Powdercrawl is a free service for checking snow depth and snowfall across Japan, using observations from the Japan Meteorological Agency (JMA) AMeDAS network. Before you choose where to ski or snowboard, see how much snow is on the ground at stations such as Hakuba or Sekiyama (Myoko) and where the most fresh snow has fallen.',
            ),
            link: localLink('観測所一覧', 'Station directory', '/stations'),
          },
          {
            question: t(
              'ChatGPT や Claude で積雪情報を調べられますか？',
              'Can I check snow conditions with ChatGPT or Claude?',
            ),
            answer: t(
              'はい。ページ上部の「Powdercrawl に接続」から ChatGPT や Claude を選ぶか、MCP 対応の AI クライアントに接続すると、例えば「白馬の過去24時間の降雪量は？」のように聞くだけで最新の観測値を調べられます。AI が受け取るデータには観測所・観測時刻・単位・出典が付くため、回答の数値を確かめやすくなります。',
              'Yes. Choose ChatGPT or Claude under “Connect Powdercrawl” at the top of this page, or connect any MCP-compatible AI client, then ask something like “How much snow fell at Hakuba in the past 24 hours?” to get the latest observations. The data your AI receives includes the station, observation time, unit and source, so you can check the figures in its answer.',
            ),
            link: localLink('MCPの接続手順', 'MCP connection guide', '/docs/mcp'),
          },
          {
            question: t('無料で使えますか？', 'Is Powdercrawl free to use?'),
            answer: t(
              'はい、無料です。会員登録やログインは不要で、広告もありません。Web サイトでも、ChatGPT などの AI サービスからでも使えます。AI サービス自体の料金は、ご利用のプランによります。',
              'Yes. Powdercrawl is free, with no sign-up, no login and no ads. Use it on this website or through an AI service such as ChatGPT. What you pay for the AI service itself depends on your plan.',
            ),
            link: localLink('過去24時間の降雪量ランキング', '24-hour snowfall ranking', rankingPath),
          },
        ],
      },
      {
        title: 'Snow Data',
        items: [
          {
            question: t('積雪深と降雪量はどう違いますか？', 'What’s the difference between snow depth and snowfall?'),
            answer: t(
              '積雪深は観測した時点で地面に積もっている雪の深さです。降雪量は、過去24時間など一定の時間に新しく降った雪の深さです。積もった雪は自重で締まったり解けたりするため、24時間降雪量が20 cmでも積雪深が20 cm増えるとは限りません。新雪の量を知りたいときは降雪量を、ベースの深さを知りたいときは積雪深を見てください。',
              'Snow depth is how deep the snow on the ground is at the time of observation. Snowfall is how much new snow fell over a period such as the past 24 hours. Snow settles under its own weight and can melt, so 20 cm of 24-hour snowfall does not always add 20 cm to the snow depth. Check snowfall for fresh snow and snow depth for the base.',
            ),
            link: methodology,
          },
          {
            question: t('スキー場の積雪はわかりますか？', 'Can I check snow depth at ski resorts?'),
            answer: t(
              'スキー場そのものの積雪は扱っていません。値は気象庁の観測所で測ったもので、たとえば白馬の観測所は標高703 mにあり、ゲレンデ上部や山頂の積雪とは異なります。近くの観測所の降雪量や積雪深の変化を目安にし、コースの状況や営業情報はスキー場の公式情報で確認してください。',
              'Not at the resorts themselves. Readings come from JMA stations, such as the Hakuba station at 703 m, and differ from snow on upper slopes or summits. Use snowfall and snow depth changes at nearby stations as a guide, and check the resort’s official information for slope conditions and whether it is open.',
            ),
          },
          {
            question: t('降雪予報や天気予報はありますか？', 'Does Powdercrawl offer snow or weather forecasts?'),
            answer: t(
              'ありません。Powdercrawl は観測された値だけを扱い、予測はしません。予報は気象庁の天気予報で確認してください。AI に聞く場合は、観測値と予報を組み合わせて検討してもらえます。',
              'No. Powdercrawl only works with observed values and makes no predictions. Check JMA weather forecasts for the outlook. If you use an AI assistant, it can weigh Powdercrawl’s observations together with a forecast.',
            ),
          },
        ],
      },
      {
        title: 'Sources',
        items: [
          {
            question: t('データの出典はどこですか？', 'Where does the data come from?'),
            answer: t(
              '気象庁が公開している観測データです。Powdercrawl はそれを取得して整理し、積雪深の変化や降雪量ランキングを計算しています。計算値は気象庁の公表値ではありません。',
              'The data comes from observations published by the Japan Meteorological Agency (JMA). Powdercrawl collects and organizes them and calculates figures such as snow depth changes and snowfall rankings. Those calculated figures are not published by JMA.',
            ),
            link: methodology,
          },
          {
            question: t('データはいつ更新されますか？', 'How often is the data updated?'),
            answer: t(
              '地上の観測値は原則1時間ごとに更新します。高層観測は日本時間9時と21時が基準で、WIS 2.0から取得できた地点から順に公開します。表示時刻は日本時間です。',
              'Ground observations normally update hourly. Upper-air observations are scheduled for 09:00 and 21:00 JST. Powdercrawl publishes each station’s report as it arrives through WIS 2.0. Times are in Japan Standard Time (JST).',
            ),
            link: localLink('全国の高層観測', 'Upper-air observations in Japan', '/upper-air'),
          },
        ],
      },
    ],
  };
}

export function renderHomeFaq(faq: HomeContent['faq']) {
  const groups = faq.groups
    .map((group) => {
      const items = group.items
        .map(
          (item) => `<details>
      <summary>${escapeHtml(item.question)}</summary>
      <p>${escapeHtml(item.answer)}${item.link ? ' ' + anchor(item.link) : ''}</p>
    </details>`,
        )
        .join('');
      return `<div class="faq-group"><h3 lang="en">${escapeHtml(group.title)}</h3><div class="faq-items">${items}</div></div>`;
    })
    .join('');
  return `<section class="home-faq" aria-labelledby="faq-heading"><h2 id="faq-heading">${escapeHtml(faq.heading)}</h2>${groups}</section>`;
}
