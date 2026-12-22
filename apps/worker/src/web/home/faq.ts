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
              '全国の雪と気象の観測値や、Open-Meteo の予報を調べられる無料サービスです。スキーやスノーボードの行き先を決める前に、どこで新雪が多く降ったか、今どれだけ積もっているか、上空の気温や風はどうかを調べられます。',
              'Powdercrawl is a free way to check snow and weather observations across Japan and compare forecasts from Open-Meteo. Before you choose where to ski or snowboard, check where the most fresh snow fell, how deep the snow is and how cold or windy it is aloft.',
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
              'はい。緯度・経度と、必要に応じて標高を指定すると、Open-Meteo の毎時予報と日別降雪量をモデル別に確認できます。Powdercrawl は各モデルの値をそのまま示します。山頂や斜面の実際の状況とは大きく異なる場合があります。',
              'Yes. You can compare hourly forecasts and daily snowfall totals from Open-Meteo by latitude, longitude and optional elevation. Powdercrawl shows each model’s values unchanged. Forecasts may differ substantially from conditions on a summit or slope.',
            ),
            link: localLink('予報の見方', 'Reading forecasts', '/methodology#forecast'),
          },
        ],
      },
      {
        title: 'Sources',
        items: [
          {
            question: t('データの出典はどこですか？', 'Where does the data come from?'),
            answer: t(
              '地上の観測値は気象庁の「最新の気象データ」とアメダスから取得しています。上空の観測値は、世界気象機関（WMO）のWIS 2.0を通じて配信される気象庁のラジオゾンデ観測に基づきます。積雪深の変化量や上空の相対湿度は Powdercrawl が計算した値です。予報の配信元は Open-Meteo です。',
              'Surface observations come from the Japan Meteorological Agency (JMA) through its latest data files and AMeDAS network. We receive JMA balloon observations through the World Meteorological Organization’s WIS 2.0 network. Powdercrawl calculates changes in snow depth and relative humidity aloft. Forecasts come from Open-Meteo.',
            ),
            link: methodology,
          },
          {
            question: t('データはいつ更新されますか？', 'How often is the data updated?'),
            answer: t(
              '地上の観測値は原則1時間ごとに更新します。高層観測は日本時間9時と21時が基準で、WIS 2.0から取得できた地点から順に公開します。予報は照会に応じて取得し、同じ条件の予報を一時的に再利用します。予報の更新時刻はモデルごとに異なります。表示時刻は日本時間です。',
              'Ground observations normally update hourly. Upper-air observations are scheduled for 09:00 and 21:00 JST. Powdercrawl publishes each station’s report as it arrives through WIS 2.0. Powdercrawl fetches forecasts on demand and caches them temporarily. Models update on different schedules. Times are in Japan Standard Time (JST).',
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
