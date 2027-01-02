import { jma } from '@powdercrawl/snow-data/jma/source';
import {
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  defaultNearbyRadiusKm,
  defaultNearbySnowLimit,
  defaultResultLimit,
  defaultSnowfallHours,
  defaultStatisticsHours,
  maxCompareStations,
  maxNearbyRadiusKm,
  maxResultLimit,
  maxSnowfallTotalHours,
  nearbySnowPath,
  overnightStartHourJst,
} from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { appEnabled, avalanchePath, webEnabled } from '../../avalanche/service';
import type { Env } from '../../env';
import { revisionReuseMs } from '../cache';
import { homeChatContent, homeChatSections } from '../home/chat';
import { homeFaqContent } from '../home/faq';
import {
  type Locale,
  link,
  linkedAgentClients,
  localPath,
  type Page,
  rankingPath,
  type Section,
  snowCoverPath,
  snowfallTotalsPath,
  statusPageUrl,
  translator,
  weatherMapPath,
} from '../model';
import { privacyPage } from './privacy';
import { termsPage } from './terms';

const historyLimitDays = historyLimitHours / 24;

export const guidePaths = ['/', '/docs', '/docs/mcp', '/methodology', '/terms', '/privacy'];
export const agentSkillPath = '/agent-onboarding/SKILL.md';

export function guide(path: string, lang: Locale, origin: string, env: Env): Page | null {
  const t = translator(lang);
  const l = (ja: string, en: string, target: string) => link(t(ja, en), localPath(target, lang));
  const rankings = l('過去24時間の降雪量ランキング', '24-hour snowfall ranking', rankingPath);
  const stations = l('観測所一覧', 'Station directory', '/stations');
  const snowCover = l('衛星積雪域マップ', 'Satellite snow cover map', snowCoverPath);
  const weatherMap =
    env.FORECAST_ENABLED === 'true' ? [l('降雪・風の地図', 'Snowfall and wind map', weatherMapPath)] : [];
  const destinations = l('山・スキー場から探す', 'Search by mountain or ski resort', nearbySnowPath);
  const skiResorts = l('スキー場一覧', 'Ski resorts', '/ski-resorts');
  const mountains = l('山一覧', 'Mountains', '/mountains');
  const avalanche = webEnabled(env)
    ? l('雪崩情報を調べる', 'Check regional avalanche information', avalanchePath)
    : undefined;
  const upperAir = l('全国の高層観測', 'Upper-air observations in Japan', '/upper-air');
  const regions = l('地域を選ぶ', 'Browse regions', '/regions');
  const mcp = l('MCPの接続手順', 'MCP connection guide', '/docs/mcp');
  const amedas = link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/');
  const methodology = l('指標と品質', 'Metrics and quality', '/methodology');
  const usage = l('ほかの接続方法と質問の例', 'Other ways to connect and example questions', '/docs');
  const agentSkillUrl = origin + agentSkillPath;
  const agentUrls = {
    chatgpt: env.CHATGPT_URL,
    claude: env.CLAUDE_URL,
    muse: lang === 'ja' ? env.MUSE_URL_JA : env.MUSE_URL_EN,
  };
  const agentPrompt =
    t('次の手順書を読み、記載の手順に従ってください。', 'Read the guide below and follow its instructions.') +
    '\n' +
    agentSkillUrl;
  switch (path) {
    case '/': {
      const chat = homeChatContent(lang);
      const faq = homeFaqContent(lang);
      const titleLines: [string, string] = ['Find your next ', 'powder day.'];
      const descriptionLines =
        lang === 'ja'
          ? [['AI エージェントに聞けば、', '滑りたい場所が', 'すぐ見つかる。']]
          : [['Ask your AI agent to quickly find a spot you’ll want to ski or ride.']];
      const gettingStarted = {
        label: 'GETTING STARTED',
        headline: ['Find fresh snow', 'with your', 'AI agent.'] as const,
        instructionSteps:
          lang === 'ja'
            ? [
                ['次のプロンプトを', 'コピーして、'],
                ['AI エージェントに', '貼り付けてください。'],
              ]
            : [['Copy the text below and paste it into your AI agent.']],
        prompt: agentPrompt,
        guide: usage,
      };
      const stationSearch = {
        label: 'SNOW SEARCH',
        avalanche,
        headline: ['Find snow', 'by', 'location.'] as const,
        descriptionPhrases:
          lang === 'ja'
            ? ['観測所の記録を調べたり、', '山やスキー場の周辺で', '降雪量と積雪深を', '比較したりできます。']
            : ['Look up a station or compare snowfall and snow depth at stations near a mountain or ski resort.'],
        queryExamples: {
          station: [
            t('白馬', 'Hakuba'),
            t('倶知安', 'Kutchan'),
            t('関山', 'Sekiyama'),
            t('菅平', 'Sugadaira'),
            t('富良野', 'Furano'),
          ],
          mountain: [
            t('羊蹄山', 'Yoteizan'),
            t('白馬岳', 'Shiromadake'),
            t('八甲田山', 'Hakkodasan'),
            t('蔵王山', 'Zaozan'),
          ],
          // The resort master only has Japanese names.
          ski_resort: ['ニセコ', '野沢温泉', '苗場', '蔵王温泉'],
        },
      };
      return {
        home: { titleLines, descriptionLines, agentUrls, chat, gettingStarted, stationSearch, faq },
        title: titleLines.join(''),
        description: descriptionLines.map((line) => line.join('')).join(t('', ' ')),
        sections: [
          {
            heading: gettingStarted.label,
            paragraphs: [
              gettingStarted.headline.join(' '),
              gettingStarted.instructionSteps.flat().join(''),
              gettingStarted.prompt,
            ],
            links: [gettingStarted.guide],
          },
          ...homeChatSections(chat, lang),
          {
            heading: stationSearch.label,
            paragraphs: [stationSearch.headline.join(' '), stationSearch.descriptionPhrases.join('')],
            links: [stations, destinations, snowCover, ...weatherMap, ...(avalanche ? [avalanche] : [])],
          },
          { heading: faq.heading },
          ...faq.groups.flatMap<Section>((group) => [
            { heading: group.title, headingLevel: 3 },
            ...group.items.map<Section>((item) => ({
              heading: item.question,
              headingLevel: 4,
              paragraphs: [item.answer],
              links: item.link ? [item.link] : [],
            })),
          ]),
        ],
      };
    }
    case '/docs': {
      const cardTitles = {
        chatgpt: t('ChatGPT プラグインを追加する', 'Add the ChatGPT plugin'),
        claude: t('Claude コネクタを追加する', 'Add the Claude connector'),
        muse: t('Muse でセットアップする', 'Set up in Muse'),
      };
      const clients = linkedAgentClients(agentUrls).map(({ key, ...client }) => ({
        ...client,
        title: cardTitles[key],
      }));
      const lead = t(
        'Powdercrawl は、次に滑りに行く場所を選ぶための情報を AI エージェントが取得できるサービスです。',
        'Powdercrawl lets AI agents retrieve information to help you choose where to ski or snowboard next.',
      );
      return {
        title: t('Powdercrawl の使い方', 'Using Powdercrawl'),
        lead,
        description:
          lead +
          t(
            'Powdercrawl を使えば、気象庁が発表する雪と気象の観測値や Open-Meteo の天気予報を調べたり、高層観測のデータから上空の気温や風を確認したりできます。',
            ' With Powdercrawl, you can look up snow and weather observations from the Japan Meteorological Agency and weather forecasts from Open-Meteo. Upper-air observations show temperatures and winds aloft.',
          ) +
          (avalanche
            ? t(
                '日本雪崩ネットワーク（JAN）が発表する山岳域の雪崩情報も確認できます。',
                ' You can also check backcountry avalanche bulletins from the Japan Avalanche Network (JAN).',
              )
            : ''),
        sections: [
          {
            id: 'connect',
            heading: t('AI エージェントにつなぐ', 'Connect your AI agent'),
            paragraphs: [
              t(
                'Powdercrawl は無料で、登録やログインは不要です。使っている AI エージェントに合わせて、次のいずれかの方法でつないでください。',
                'Powdercrawl is free, with no sign-up or login. Connect it in whichever way suits your AI agent.',
              ),
            ],
          },
          {
            heading: t('ChatGPT・Claude・Muse', 'ChatGPT, Claude and Muse'),
            headingLevel: 3,
            paragraphs: [
              clients.length
                ? t(
                    '使っているサービスを選び、開いた画面の案内に従ってください。ホームの「Powdercrawl に接続」からも選べます。',
                    'Choose your service below and follow the steps on the screen that opens. You can also choose it under “Connect Powdercrawl” on the home page.',
                  )
                : t(
                    'ホームの「Powdercrawl に接続」で使っているサービスを選び、開いた画面の案内に従ってください。',
                    'Choose your service under “Connect Powdercrawl” on the home page and follow the steps on the screen that opens.',
                  ),
            ],
            clients,
          },
          {
            heading: t('そのほかの AI エージェント', 'Other AI agents'),
            headingLevel: 3,
            paragraphs: [
              t(
                '次のプロンプトをコピーして、AI エージェントに貼り付けてください。エージェントが手順書を読み、接続の手順を進めます。',
                'Copy the text below and paste it into your AI agent. The agent reads the guide and works through the connection steps.',
              ),
            ],
            prompt: agentPrompt,
          },
          {
            heading: t('MCP クライアント', 'MCP clients'),
            headingLevel: 3,
            paragraphs: [
              t(
                'MCP に対応したクライアントには、リモート MCP サーバーとして自分で追加できます。接続先の URL と設定は「MCPの接続手順」にまとめています。',
                'Add Powdercrawl to any MCP client as a remote MCP server. The MCP connection guide lists the URL and settings.',
              ),
            ],
            links: [mcp],
          },
          {
            id: 'roles',
            heading: t('Powdercrawl の役割', 'What Powdercrawl does'),
            paragraphs: [
              t(
                'Powdercrawl はデータを用意し、読み解くのは AI エージェントです。行き先を決めるのはあなたです。',
                'Powdercrawl supplies the data, your AI agent makes sense of it, and you decide where to ride.',
              ),
            ],
            table: {
              headers: [t('担当', 'Who'), t('すること', 'What they do')],
              rowHeader: 0,
              rows: [
                [
                  'Powdercrawl',
                  t(
                    '地上と上空の観測値、観測値からの計算結果、Open-Meteo のモデル別予報を、時刻と出典を添えて返す',
                    'Reports surface and upper-air observations, calculations based on them and Open-Meteo forecasts by model, with times and sources',
                  ),
                ],
                [
                  t('AI エージェント', 'AI agent'),
                  t(
                    '観測値と予報を読み解き、行き先を提案する',
                    'Interprets observations and forecasts and suggests where to ride',
                  ),
                ],
                [
                  t('あなた', 'You'),
                  t(
                    '行き先を決め、現地の状況と安全を確かめる',
                    'Choose where to ride, and check local conditions and safety',
                  ),
                ],
              ],
            },
          },
          {
            heading: t('質問する', 'Ask about the snow'),
            paragraphs: [
              t(
                'AI エージェントにつないだら、普段の言葉で質問してください。地点と期間を入れると、答えが具体的になります。',
                'Once connected to an AI agent, ask in your own words. Name a place and a period for a more specific answer.',
              ),
            ],
            bullets: [
              t('過去24時間で新雪が多かったのはどこ？', 'Where has the most fresh snow fallen in the past 24 hours?'),
              t(
                '白馬岳に近い観測所の24時間降雪量と積雪深を教えて',
                'How much snow fell in the past 24 hours at stations near 白馬岳, and how deep is the snow?',
              ),
              t(
                '北海道で過去72時間の降雪量が多い観測所を3つ教えて',
                'Which three stations in Hokkaido had the most snowfall in the past 72 hours?',
              ),
              t(
                '倶知安の直近3時間の降雪量を1時間ごとに教えて',
                'How much snow fell in each of the last three hours at Kutchan?',
              ),
              t(
                '肘折と只見の過去24時間の降雪量を比べて',
                'Compare snowfall over the past 24 hours at Hijiori and Tadami.',
              ),
              t(
                '白馬の積雪深は3日前からどれだけ変わった？',
                'How much has the snow depth at Hakuba changed over three days?',
              ),
              t(
                '長野県の標高1,000 m以上で、過去24時間に5 cm以上降った観測所は？',
                'Which stations in Nagano Prefecture at or above 1,000 m had at least 5 cm of snowfall in the past 24 hours?',
              ),
              t(
                '白馬の過去24時間の観測値と、明朝の標高1,800 m付近の降雪予報を分けて見せて',
                'Show the past 24 hours of observations at Hakuba and, separately, tomorrow morning’s snowfall forecasts near 1,800 m.',
              ),
            ],
            afterBullets: [
              t(
                '予報を取得する際は、地点の緯度・経度と、指定した場合は標高を Open-Meteo に送ります。予報の引用リンクにも指定した位置が含まれます。',
                'To fetch a forecast, Powdercrawl sends the coordinates and any requested elevation to Open-Meteo. Forecast links also include the requested location.',
              ),
            ],
          },
          {
            heading: t('答えを確かめる', 'Check the answer'),
            paragraphs: [
              t(
                '観測値は観測所名と観測時刻を、予報はモデル名と対象時刻、取得時刻を確認してください。回答の数値と単位は出典のページで確かめられます。ページが示されていなければ、AI に出典を尋ねてください。',
                'Check the station and observation time for readings. For forecasts, check the model, time the forecast covers and retrieval time. Open the source page to verify values and units. If the answer does not link to it, ask your AI for the source.',
              ),
              t(
                '地上の観測値を使うときは、観測所の標高と行き先からの距離を確かめてください。上空を観測する気球は風で流されます。どちらの値もゲレンデや山頂の状況とは異なる場合があります。',
                'For surface readings, check the station’s elevation and distance from your destination. Weather balloons drift with the wind. Conditions on a slope or summit may differ from either reading.',
              ),
              t(
                '積雪深と降雪量の違いや、観測時刻と品質情報の見方は「指標と品質」で説明しています。',
                'Metrics and quality explains the difference between snow depth and snowfall, and how to read observation times and quality information.',
              ),
            ],
            links: [methodology],
          },
          {
            heading: t('Web サイトで調べる', 'Browse the website'),
            paragraphs: [
              t(
                'ホームで「山・スキー場」を選び、目的地の名前を入力してください。候補が出たら、所在地や標高を見て選びます。スキー場一覧と山一覧では、都道府県から目的地を選べます。スキー場では上部と山麓を切り替えられます。表示する降雪量と積雪深は、周辺の気象庁観測所で測った値です。',
                'On the home page, choose mountains and ski resorts and enter a name. If a list appears, use the locations and elevations to choose a place. You can also browse ski resorts and mountains by prefecture. For a resort, you can switch between the upper slope and the base. Snowfall and snow depth come from nearby JMA stations.',
              ),
              t(
                'AI の回答に出てきた観測所の値は、この Web サイトで確かめられます。ホームの検索や観測所一覧から、観測所名や番号、地域名、所在地で探せます。',
                'Check the station readings in your AI’s answer on this website. Search on the home page or in the station directory by station name, number, region or Japanese address.',
              ),
              t(
                '観測所ページでは、最新の積雪深と3日前・7日前からの変化、直近72時間までの降雪量を確認できます。毎時の値は最大' +
                  historyLimitDays +
                  '日分、日別の値は最大' +
                  dailyHistoryLimitDays +
                  '日分さかのぼれます。降水量や気温、風を観測している地点では、それらの値も表示します。',
                'Station pages show the latest snow depth, how it has changed over 3 and 7 days, and snowfall over periods of up to 72 hours. Browse up to ' +
                  historyLimitDays +
                  ' days of hourly readings or ' +
                  dailyHistoryLimitDays +
                  ' days of daily observations. Stations that measure precipitation, temperature or wind show those readings too.',
              ),
              t(
                '降雪量ランキングでは、全国や地域ごとに同じ基準時刻の降雪量で観測所を比べられます。',
                'Snowfall rankings compare stations nationwide or by area at the same reference time.',
              ),
              t(
                '高層観測では、全国の上空の気温、露点温度、算出相対湿度を同じ気圧面で比較できます。地点名を選ぶと、過去7日間の気温、風、高度を確認できます。',
                'Compare temperature, dew point and calculated relative humidity at the same pressure level across Japan. Select an upper-air station to see seven days of temperature, wind and height observations.',
              ),
              t(
                '観測所ページを AI に読ませたいときは、ページ末尾の「このページの Markdown 版」のリンクを渡してください。',
                'To have an AI read a station page, give it the “Markdown version of this page” link at the end of the page.',
              ),
            ],
            links: [stations, destinations, skiResorts, mountains, regions, rankings, upperAir],
          },
          ...(avalanche
            ? [
                {
                  heading: t('雪崩情報を確認する', 'Check avalanche information'),
                  paragraphs: [
                    t(
                      '発表区域名、山名、スキー場名、または緯度・経度で、日本雪崩ネットワーク（JAN）の発表を探せます。危険度の対象は山岳域（バックカントリー）です。スキー場内の評価には使えません。',
                      'Search by bulletin region, mountain, ski resort or coordinates for Japan Avalanche Network (JAN) information. Ratings cover the backcountry and do not apply inside ski resorts.',
                    ),
                    ...(appEnabled(env)
                      ? [
                          t(
                            'MCP Apps に対応したチャットでは、会話内で雪崩危険度を確認できます。非対応のチャットでも、有効な発表があれば発表日時と有効期限（日本時間）を確認できます。回答のリンクを開くと、3つの標高帯の危険度が表示されます。',
                            'Chats that support MCP Apps can show avalanche danger ratings directly. Other chats can show when JAN issued the current bulletin and when it expires (JST). Open the link in the answer to check the ratings for all three elevation bands.',
                          ),
                        ]
                      : []),
                  ],
                  links: [
                    avalanche,
                    l('雪崩危険度の見方', 'Reading avalanche danger ratings', '/methodology#avalanche'),
                  ],
                },
              ]
            : []),
          {
            heading: t('うまくいかないとき', 'If something goes wrong'),
            paragraphs: [
              t(
                '接続できないときや観測値が更新されないときは、ステータスページで稼働状況を確認してください。よくある質問はホームにまとめています。',
                'If you cannot connect or readings stop updating, check the status page for service availability. The home page answers common questions.',
              ),
            ],
            links: [
              link(t('ステータス', 'Status'), statusPageUrl),
              link(t('よくある質問', 'FAQ'), localPath('/', lang) + '#faq-heading'),
            ],
          },
        ],
      };
    }
    case '/docs/mcp':
      return {
        title: t('MCP接続手順', 'Connect via MCP'),
        description: t(
          'Streamable HTTPに対応したAIクライアントから、登録不要で観測値と Open-Meteo の予報を照会できます。',
          'Connect a Streamable HTTP MCP client to query observations and Open-Meteo forecasts without an account.',
        ),
        sections: [
          {
            heading: t('接続先', 'Connection'),
            paragraphs: [
              t(
                'クライアントでリモートMCPサーバーを追加し、次のURLとStreamable HTTPを指定してください。認証方式は「なし」を選びます。',
                'Add a remote MCP server in your client, enter the URL below, select the Streamable HTTP transport and choose no authentication.',
              ),
              origin + '/mcp',
            ],
            links: [
              link(
                t('AIエージェント向けの利用手順（英語のSKILL.md）', 'Instructions for AI agents (SKILL.md)'),
                agentSkillPath,
              ),
            ],
          },
          {
            id: 'mcp-tools',
            heading: t('読み取り専用ツール', 'Read-only tools'),
            table: {
              headers: ['Tool', t('用途', 'Use')],
              rows: [
                [
                  'search_stations',
                  t(
                    '名前・番号・地域・所在地・観測項目から観測所を探す',
                    'Find stations by name, number, region, address or observation element',
                  ),
                ],
                [
                  'list_regions',
                  t(
                    'region に指定できる地方・広域エリア・都道府県の slug、名称、読み、各エリアに含まれる都道府県を確認する',
                    'List regions, multi-prefecture areas and prefectures, with their slugs, names, readings and the prefectures each area covers',
                  ),
                ],
                [
                  'find_nearby_stations',
                  t(
                    '指定した緯度・経度から近い順に観測所を探す。検索半径は既定' +
                      defaultNearbyRadiusKm +
                      ' km、最大' +
                      maxNearbyRadiusKm +
                      ' km。JSTの観測時刻・時間帯を指定すると、天気を記録した観測所と記録時刻数が分かる',
                    'Find stations nearest to the supplied coordinates within a radius of ' +
                      defaultNearbyRadiusKm +
                      ' km by default, up to ' +
                      maxNearbyRadiusKm +
                      ' km. Supply a JST hour or range to find stations that reported weather and see how many hours each station reported.',
                  ),
                ],
                [
                  'get_nearby_snow',
                  t(
                    `山名・スキー場名を query に指定する。候補が出たら選んだ地点の ID を place_id に指定して再検索する。既定では半径${defaultNearbyRadiusKm} km 内の気象庁観測所を近い順に最大${defaultNearbySnowLimit}か所選び、${defaultSnowfallHours}時間降雪量と積雪深を示す。スキー場は上部が起点。山麓から探すには point に base を指定する。期間は period_hours、半径は radius_km、観測所数は limit で変更できる`,
                    `Pass a mountain or ski resort name as query. If candidates appear, pass the chosen ID as place_id. By default, see ${defaultSnowfallHours}-hour snowfall and snow depth at up to ${defaultNearbySnowLimit} nearest JMA stations within ${defaultNearbyRadiusKm} km. Resort searches start at the upper area. Set point to base to search from the base. Adjust period_hours, radius_km and limit for the period, radius and station count.`,
                  ),
                ],
                [
                  'get_live_cameras',
                  t(
                    'query にスキー場名や登録済みの別名を指定する。白馬などのエリア名で候補が出たら、選んだ ID を place_id に指定する。配信 URL と雪尺の読み方が分かる。映像はクライアント側で取得・解析し、画像内の撮影日時を優先して確認する',
                    'Pass a resort name or registered alias in query. For an area such as Hakuba Valley, choose a resort and pass its ID in place_id for camera links and gauge instructions. The client checks the footage, giving priority to the timestamp in the image.',
                  ),
                ],
                [
                  'get_latest_observations',
                  t(
                    '積雪深と3日前・7日前からの変化、期間別・シーズン累積の降雪量、降水量、気温・風と当日の極値を確認する。観測している地点では、気温・風と同じ時刻の相対湿度・日照時間・天気・視程も取得できる',
                    'Read snow depth and its 3-day and 7-day changes, rolling and season snowfall, precipitation, temperature, wind and reporting-day extremes. Where a station observes them, get relative humidity, sunshine duration, weather and visibility for the same hour as temperature and wind.',
                  ),
                ],
                [
                  'get_observation_history',
                  t(
                    '各時刻の降雪量・降水量・気温・風とその時点までの極値を取得する。観測している地点では同時刻の相対湿度・日照時間・天気・視程も確認できる（既定' +
                      defaultHistoryHours +
                      '時間、最大' +
                      historyLimitHours +
                      '時間）。interval に daily を指定すると日別値を取得でき、days は既定' +
                      dailyHistoryDefaultDays +
                      '日・最大' +
                      dailyHistoryLimitDays +
                      '日。from_jst と to_jst で期間を指定すると、時間帯降雪量と同じく開始時刻を含まず終了時刻を含む。elements に ["snowfall1h"] を指定すると各時刻の1時間降雪量だけを、"temperature"・"wind"・"precipitation1h"・"presentWeather" を加えると同じ時刻の気温・風・1時間降水量・天気も返す',
                    'Get hourly snow, precipitation, temperature, wind and reporting-day extremes. Where a station observes them, compare snowfall with relative humidity, sunshine duration, weather and visibility for the same hour (default ' +
                      defaultHistoryHours +
                      ' hours, maximum ' +
                      historyLimitHours +
                      '), or set interval to daily for daily snow maxima and precipitation totals (days defaults to ' +
                      dailyHistoryDefaultDays +
                      ', maximum ' +
                      dailyHistoryLimitDays +
                      '). Set from_jst and to_jst for a fixed period, which excludes the start hour and includes the end hour like time-window snowfall. Set elements to ["snowfall1h"] to return only the 1-hour snowfall for each hour, and add "temperature", "wind", "precipitation1h" or "presentWeather" for the temperature, wind, 1-hour precipitation or weather at the same hour',
                  ),
                ],
                [
                  'get_rankings',
                  t(
                    '全国・地方・広域エリア・都道府県で降雪量の順位を調べる。期間は3・6・12・24・48・72時間から選択（既定' +
                      defaultSnowfallHours +
                      '時間）。既定' +
                      defaultResultLimit +
                      '件、最大' +
                      maxResultLimit +
                      '件',
                    'Rank stations nationwide or by region, multi-prefecture area or prefecture using snowfall for 3, 6, 12, 24, 48 or 72 hours (default ' +
                      defaultSnowfallHours +
                      ' hours, ' +
                      defaultResultLimit +
                      ' results, maximum ' +
                      maxResultLimit +
                      ')',
                  ),
                ],
                [
                  'get_snowfall_totals',
                  t(
                    '時間帯降雪量（指定した正時の間の1時間降雪量の合計）を観測所ごとに求め、全国・地域で順位を付けるか、1〜' +
                      maxCompareStations +
                      '地点を比べる。時刻を省くと、直近の' +
                      overnightStartHourJst +
                      '時から最新の公開時刻までを合計する。期間は1〜' +
                      maxSnowfallTotalHours +
                      '時間',
                    'Time-window snowfall: add up 1-hour snowfall between whole JST hours at each station, then rank Japan or an area, or compare 1–' +
                      maxCompareStations +
                      ' stations. Without times, the window runs from the latest ' +
                      overnightStartHourJst +
                      ':00 JST to the latest published hour. Windows last 1–' +
                      maxSnowfallTotalHours +
                      ' hours.',
                  ),
                ],
                [
                  'compare_stations',
                  t(
                    '指定した2〜10地点の積雪深と期間降雪量を同一時刻で比較する',
                    'Compare snow depth and rolling snowfall for 2–10 selected stations at a common observation time',
                  ),
                ],
                [
                  'get_statistics',
                  t(
                    '1地点の積雪深の最小・最大・平均と、有効な観測数・充足率を調べる。対象は直近1〜' +
                      historyLimitHours +
                      '時間（既定' +
                      defaultStatisticsHours +
                      '時間）',
                    'Get minimum, maximum and mean snow depth, the valid observation count and coverage at one station over the last 1–' +
                      historyLimitHours +
                      ' hours (default ' +
                      defaultStatisticsHours +
                      ')',
                  ),
                ],
                [
                  'search_observations',
                  t(
                    '地域、標高、積雪深、期間降雪量を組み合わせて観測所を絞り込み、降雪量または積雪深で並べる',
                    'Filter stations by region, elevation, snow depth and rolling snowfall, then sort by snowfall or snow depth',
                  ),
                ],
                [
                  'get_upper_air_observations',
                  t(
                    '全国の高層観測を同じ基準時刻で比較する。reference_at で観測回、pressure_hpa で850・700・500 hPaのいずれかを選べる',
                    'Compare upper-air observations across Japan for one sounding time. Select a reference_at time or a pressure_hpa level of 850, 700 or 500 hPa.',
                  ),
                ],
                [
                  'get_upper_air_history',
                  t(
                    '高層観測のWMO地点番号を wmo_station_id に指定し、気温・高度・風を取得する。days は1〜7日（既定7日）。pressure_hpa で気圧面を選べる',
                    'Pass a radiosonde wmo_station_id for temperature, height and wind over 1–7 days (days defaults to 7). Filter by pressure_hpa to select one level.',
                  ),
                ],
                [
                  'show_snow_cover',
                  t(
                    '北海道から長野県南部までのスキー場が多い地域を中心に積雪域を表示する。「全国表示」で日本全体を確認できる。緯度 latitude と経度 longitude を指定するとその格子の積雪判定と観測日を返す。date は対象日（UTC、YYYY-MM-DD）で、既定は最新の配信日。',
                    'The map opens on ski regions from Hokkaido to southern Nagano. Select Show Japan for the full country. Supply latitude and longitude together for a pixel determination and observation date. Use date (YYYY-MM-DD, UTC) to select a daily product. Defaults to the latest available day.',
                  ),
                ],
                [
                  'show_weather_map',
                  t(
                    '解析降雪量から予報まで地図でたどる。model で icon、ifs、gfs、msm を切り替える。wind で地上の風、temperature に 850 または 700 を指定して上空の気温を表示する。latitude と longitude で中心を指定できる。',
                    'Follow snowfall from analysis to forecast. Use model to select icon, ifs, gfs or msm. Set wind for surface flow and temperature to 850 or 700 for temperatures aloft. Supply latitude and longitude to center the map.',
                  ),
                ],
                [
                  'get_weather_forecast',
                  t(
                    '山やスキー場の place_id、または緯度・経度と任意の標高（m）で、Open-Meteo の毎時予報と日別降雪量を取得する。スキー場の point は上部（upper、既定）か麓（base）を指定する。forecast_days は日本時間の今日から1〜7日間（既定3日）。models でモデル、hourly で毎時の項目を選ぶ。上空の気温は hourly に temperature_850hPa、temperature_700hPa、temperature_500hPa を指定する',
                    'Get hourly forecasts and daily snowfall totals from Open-Meteo by mountain or ski resort place_id, or by coordinates and optional elevation in metres. For resorts choose upper (default) or base. Set forecast_days to 1–7 days starting today in JST (default 3). Use models to pick forecast models and hourly to select hourly variables. For temperatures aloft, explicitly select temperature_850hPa, temperature_700hPa and temperature_500hPa.',
                  ),
                ],
                [
                  'compare_places',
                  t(
                    '山やスキー場の上部・麓を2〜5地点指定し、最寄りの観測所の積雪深・降雪量と各地点周辺のモデル別予報を比較する。観測所が共通なら観測値は1件。観測だけなら include_forecast を false にする',
                    'Compare Open-Meteo model forecasts near 2–5 mountains, resort upper areas or bases. Shared stations report snow depth and snowfall once. Set include_forecast to false for observations only.',
                  ),
                ],
              ],
            },
          },
          {
            heading: t('雲量予報の取得例', 'Requesting cloud cover forecasts'),
            headingLevel: 3,
            paragraphs: [
              t(
                '今夜から明朝にかけて雪や雲がどう変わるかを調べるには、get_weather_forecast または compare_places で forecast_days を 2 にします。hourly に snowfall、temperature_2m、wind_speed_10m、cloud_cover（総雲量）、cloud_cover_low（下層雲量）をまとめて指定します。',
                'To follow snow and clouds from tonight through tomorrow morning, set forecast_days to 2 in get_weather_forecast or compare_places. Request snowfall, temperature_2m, wind_speed_10m, cloud_cover (total) and cloud_cover_low together in hourly.',
              ),
              t(
                '雲の広がりを高度別に比べるには、cloud_cover_mid（中層雲量）と cloud_cover_high（上層雲量）も加えます。4モデル・2日間なら、5項目で3地点、7項目で2地点まで比較できます。',
                'Add cloud_cover_mid and cloud_cover_high to compare cloud cover by layer. With four models over two days, you can compare up to three places with five variables or two places with all seven.',
              ),
            ],
          },
          {
            heading: t('質問の例', 'Example questions'),
            paragraphs: [
              t(
                '白馬岳と白馬八方尾根スキー場の上部・麓の周辺で、昨晩の降雪量と明朝8時の気温・風速予報を比較して。',
                'Compare last night’s nearby snowfall and tomorrow’s 08:00 temperature and wind forecasts near Mount Shirouma and the upper area and base of Hakuba Happo-One.',
              ),
              t(
                '倶知安の直近3時間の降雪量を1時間ごとに教えて。',
                'How much snow fell in each of the last three hours at Kutchan?',
              ),
              t(
                '肘折と只見の過去6時間の降雪量を比べて。',
                'Compare snowfall over the past six hours at Hijiori and Tadami.',
              ),
              t(
                '青森県で、積雪深が100 cm以上の観測所は？',
                'Which stations in Aomori Prefecture have at least 100 cm of snow on the ground?',
              ),
              t(
                '北緯36.7度、東経137.83度、標高1,800 m付近で、明朝の1時間ごとの降雪量をモデル別に教えて。予報にどれくらい差がある？',
                'How much snow does each model forecast per hour tomorrow morning near 36.7° N, 137.83° E at 1,800 m? Do they agree?',
              ),
            ],
            links: [
              stations,
              rankings,
              upperAir,
              snowCover,
              ...weatherMap,
              l('予報の見方', 'Reading forecasts', '/methodology#forecast'),
            ],
          },
          {
            heading: t('接続できない場合', 'If you cannot connect'),
            paragraphs: [
              t('ステータスページで稼働状況を確認してください。', 'Check the status page for service availability.'),
            ],
            links: [link(t('ステータス', 'Status'), statusPageUrl)],
          },
        ],
      };
    case '/methodology':
      return {
        title: t('指標と品質', 'Metrics and quality'),
        description: t(
          '地上と上空の観測時刻と品質情報、積雪深の変化量や上空の相対湿度の計算方法、Open-Meteo の予報の見方を説明します。',
          'Learn how to read observation times, quality flags and Open-Meteo forecasts, and how Powdercrawl calculates snow depth changes and relative humidity aloft.',
        ),
        sections: [
          { heading: t('観測値と品質情報', 'Observations and quality information') },
          {
            id: 'upper-air',
            headingLevel: 3,
            heading: t('高層観測の時刻と指定気圧面', 'Sounding times and standard pressure levels'),
            paragraphs: [
              t(
                '気象庁のラジオゾンデ観測の基準時刻は日本時間の9時と21時です。気球は上昇しながら観測するため、放球日時や850・700・500 hPaの各面の通過日時は地点や気圧面ごとに異なります。通過日時は放球日時に電文の経過秒数を加えたものです。通過日時が分からない面は「不明」と表示し、基準時刻や公開日時で補いません。',
                'JMA schedules radiosonde observations for 09:00 and 21:00 JST. Balloons measure as they rise, so launch times and the time at each of 850, 700 and 500 hPa vary by station and level. The time at a level is the launch time plus the elapsed seconds in the report. When it is not known, pages show Unknown rather than the reference or publication time.',
              ),
              t(
                '気圧面の高度は気象条件で変わります。表の高度はジオポテンシャル高度（gpm）です。気球は風で流れるため、放球地点の真上や同じ高さのゲレンデの気温とは異なる場合があります。',
                'The height of a pressure level changes with the weather. Tables show geopotential height in geopotential metres (gpm). Balloons drift with the wind. Temperatures can differ from those directly above the launch site or on a slope at a similar height.',
              ),
              t(
                'Powdercrawl はWIS 2.0のCoreデータから高分解能BUFRの指定気圧面を抽出し、単位を変換します。IUKCは100 hPa到達時の途中報、IUSCは観測終了報です。終了報も後で訂正されることがあります。',
                'Powdercrawl extracts standard pressure levels from high-resolution BUFR reports distributed as WIS 2.0 Core data and converts units. IUKC covers the ascent to 100 hPa. IUSC covers the completed sounding and may still be corrected.',
              ),
              t(
                '露点温度は電文の観測値です。Powdercrawl は同じ電文・気圧面の気温 T と露点温度 Td から、相対湿度（%）を 100 × es(Td) / es(T) で算出します。es は Murphy & Koop（2005）式（10）による液体の水に対する飽和水蒸気圧です。氷点下でも液体の水を基準にします。',
                'Dew point is reported in the sounding. Powdercrawl calculates relative humidity (%) as 100 × es(Td) / es(T) from temperature T and dew point Td in the same report at the same level. Even below freezing, es is the saturation vapour pressure over liquid water from Murphy & Koop (2005), equation (10).',
              ),
              t(
                '両方の値が123 Kを超え332 K未満のときだけ、丸める前の値で計算します。湿潤空気の増強係数の差を無視した近似で、気象庁の公表湿度と異なる場合があります。表示桁数は測定精度を示しません。入力値の精度や丸めで100%を超える場合もあり、過飽和とは断定できません。',
                'Both unrounded inputs must be above 123 K and below 332 K. The approximation ignores differences in moist-air enhancement factors and may differ from published JMA humidity. Displayed digits do not indicate measurement accuracy. Input precision or rounding may yield values above 100% without establishing supersaturation.',
              ),
              t(
                '全国の表は1地点以上の観測を公開した最新回を示します。未着は電文をまだ受信していない状態で、取り込み失敗、指定面なし、個々の要素の欠測と区別します。別の観測回の値や補間値は使いません。',
                'The national table uses the latest reference time with at least one published report. A report that has not arrived is distinct from an ingestion failure, an absent pressure level or a missing reading. Gaps remain empty.',
              ),
            ],
            links: [
              upperAir,
              link('Murphy & Koop (2005)', 'https://doi.org/10.1256/qj.04.94'),
              link(
                t('気象庁の高層気象観測', 'JMA radiosonde observations'),
                'https://www.jma.go.jp/jma/kishou/know/upper/kaisetsu.html',
              ),
              link(
                t('高層実況気象報の仕様', 'JMA upper-air report specifications'),
                'https://www.data.jma.go.jp/suishin/catalogue/format/FcdIctJikkyo102_format.pdf',
              ),
            ],
          },
          {
            heading: t('積雪深と降雪量', 'Snow depth and snowfall'),
            headingLevel: 3,
            paragraphs: [
              t(
                '積雪深は観測時刻に地面を覆う雪の深さです。1時間降雪量と24時間降雪量は、それぞれ観測時刻までの1時間、24時間に降った雪の深さです。単位はいずれもcmです。',
                'Snow depth measures the snow on the ground at the observation time. The 1-hour and 24-hour snowfall totals measure how much snow fell during each period ending at that time. All three values are in centimetres.',
              ),
              t(
                '日最深積雪は、その日の積雪深の最大値です。24時間降雪量の日最大値は、その日の1時から24時までの各正時における24時間降雪量のうち、最も大きい値です。集計区間が前日にまたがることもあります。シーズン累積降雪量は、気象庁が示す起算日から集計終了日までの降雪量の合計です。',
                'Daily maximum snow depth is the greatest depth recorded that day. Daily maximum 24-hour snowfall is the largest 24-hour total ending on the hour from 01:00 through 24:00 that day. The 24-hour window can extend into the previous day. Season snowfall is the total from JMA’s stated start date through its reporting end date.',
              ),
              t(
                '「積雪なし」は、その時刻にその観測地点で積雪が観測されなかったことを示します。気象庁の表記では「現象なし（--）」に当たります。一部の地点では、積雪が1 cm未満の場合にもこの記号を使います。',
                '“No snow on the ground” means the station observed no snow cover at that time. JMA records this as “no phenomenon” (--). Some stations also use this symbol for snow cover under 1 cm.',
              ),
            ],
            links: [
              link(
                t('気象庁「雪の状況」集計方法と凡例', 'JMA snow measurements and symbols'),
                jma + 'snc_rct/legend.html',
              ),
            ],
          },
          {
            heading: t('降水量', 'Precipitation'),
            headingLevel: 3,
            paragraphs: [
              t(
                '降水量は、雨や雪などを水に換算した量で、単位はmmです。期間降水量は観測時刻までの合計、対象日の累計降水量は、その日の0時から観測時刻までの合計です。日本時間の0時の観測値は前日の24時にあたり、前日分の日降水量を示します。',
                'Precipitation is the water equivalent of rain, snow and other precipitation, measured in mm. Rolling totals end at the observation time. The daily accumulation starts at 00:00 JST on the reporting date. The observation at midnight corresponds to 24:00 JST on the preceding day and reports that day’s total.',
              ),
            ],
            links: [link(t('気象庁の降水量CSV', 'JMA precipitation CSV'), jma + 'docs/csv_dl_format_preall.html')],
          },
          {
            heading: t('気温・風向・風速', 'Temperature and wind'),
            headingLevel: 3,
            paragraphs: [
              t(
                '毎時の気温（°C）は正時の観測値です。風向と風速（m/s）は観測前10分間の平均で、風向は風が吹いてくる方角です。別の場所に設置されたセンサーは観測地点欄に所在地を示します。',
                'Hourly air temperature (°C) is measured on the hour. Wind direction and speed (m/s) are averages for the preceding ten minutes. Direction indicates where the wind comes from. The observation site table identifies sensors at a separate location.',
              ),
              t(
                '最高・最低気温、最大風速（10分間平均）、最大瞬間風速は、対象日の集計時刻までに気象庁が記録した極値です。それぞれの記録時刻は正時以外も含み、風の極値にはその時の風向も付きます。日本時間0時に対応する前日24時のCSVは前日分として掲載します。値、記録時刻、風向にはそれぞれ品質情報があります。',
                'JMA reports the highest and lowest temperature, the maximum ten-minute mean wind speed and the maximum gust so far on the reporting day. Each extreme has its own occurrence time, which can be between hours. Wind extremes include the direction at that time. A CSV reporting 24:00 on the previous JST date belongs to that date. Values, occurrence times and directions have separate quality flags.',
              ),
            ],
            links: [
              amedas,
              link(t('気象庁の風の極値CSV', 'JMA wind extremes CSV'), jma + 'docs/csv_dl_format_mxwsp.html'),
            ],
          },
          {
            heading: t(
              '相対湿度・日照時間・天気・視程',
              'Relative humidity, sunshine duration, weather and visibility',
            ),
            headingLevel: 3,
            paragraphs: [
              t(
                'アメダスは、観測している地点の毎時の相対湿度（%）と、観測時刻までの1時間に日が照った時間（h）を公表しています。気象台など天気を観測する地点では、自動観測による天気と水平視程（m）も公表しています。観測所のページには、その地点が報告している項目だけを表示します。',
                'AMeDAS publishes hourly relative humidity (%) and the hours of sunshine in the hour ending at the observation time (h) for stations that observe them. Weather stations such as meteorological observatories also report weather from automatic observation and horizontal visibility (m). Station pages show only the elements a station reports.',
              ),
              t(
                '気象官署と特別地域気象観測所では日照計で観測し、それ以外の地域気象観測所では気象衛星等のデータから気象庁が推計した日照時間を公表しています。',
                'JMA measures sunshine duration with recorders at meteorological observatories and special automated weather stations. At other regional stations, JMA publishes an estimate based on satellite and other data.',
              ),
              t(
                '天気は、気象庁のアメダスのページと同じ名称とコードで表示します。コード30（天気不明）と31（欠測）は天気を記録していないため「欠測」と表示し、周辺観測所の天気の検索でも数えません。',
                'Weather appears with the name and code used on JMA’s AMeDAS page. Codes 30 (unknown) and 31 (missing) report no weather. They appear as “Missing” and do not count in the nearby weather search.',
              ),
            ],
            links: [
              amedas,
              link(
                t('気象庁 アメダスの日照時間', 'How JMA obtains AMeDAS sunshine duration'),
                'https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html',
              ),
            ],
          },
          {
            heading: t('気象庁 最新データCSVの品質コード', 'JMA latest data CSV quality codes'),
            headingLevel: 3,
            paragraphs: [
              t(
                '気象庁は品質0を観測（統計）対象外の要素としています。品質0の項目は「観測なし」と表示します。',
                'JMA uses quality 0 for elements outside observation or statistics. Readings with quality 0 are shown as “Not observed”.',
              ),
            ],
            table: {
              headers: [t('コード', 'Code'), t('意味', 'Meaning')],
              rows: [
                ['8', t('正常値', 'Normal')],
                ['5', t('準正常値', 'Quasi-normal')],
                ['4', t('資料不足値', 'Insufficient data')],
                ['3', t('疑問値', 'Questionable')],
                ['2', t('利用不適値', 'Unsuitable')],
                ['1', t('資料なし・未報告', 'Absent or unreported')],
                ['0', t('統計しない', 'Not calculated')],
              ],
            },
            links: [
              link(
                t('気象庁 最新データCSVの品質情報', 'JMA latest data CSV quality definitions'),
                jma + 'docs/csv_dl_format_remark.html',
              ),
            ],
          },
          {
            heading: t('アメダスの毎時観測値の品質', 'AMeDAS quality flags for hourly readings'),
            headingLevel: 3,
            paragraphs: [
              t(
                'アメダスの1時間降雪量と、毎時の気温・風向・風速・相対湿度・日照時間・天気・視程には、項目ごとに品質フラグ（AQC）が付きます。AQC 0は正常値、1は準正常値、4は資料不足値です。AQC 7の項目は「観測なし」と表示します。1時間降雪量は、品質フラグがない場合も「観測なし」です。',
                'AMeDAS assigns a quality flag (AQC) to each hourly snowfall, temperature, wind direction, wind speed, relative humidity, sunshine duration, weather and visibility reading. AQC 0 means normal, 1 means quasi-normal and 4 means insufficient data. Readings with AQC 7 are shown as “Not observed”. So is 1-hour snowfall without a quality flag.',
              ),
            ],
            links: [amedas],
          },
          {
            heading: t('降雪量CSVの更新時刻', 'When JMA updates its snowfall CSV'),
            headingLevel: 3,
            paragraphs: [
              t(
                '気象庁は当日の降雪量CSVを1時間ごとに更新します。毎時00分の観測分が掲載されるのは、その時間の50分過ぎです。',
                'JMA updates the current day’s snowfall CSV hourly. Each update appears after 50 minutes past the hour and contains observations from the start of that hour.',
              ),
            ],
            links: [
              link(
                t('気象庁 最新データCSVの更新時間', 'JMA latest data CSV update schedule'),
                jma + 'docs/csv_dl_readme.html',
              ),
            ],
          },
          { heading: t('Powdercrawl の計算・表示ルール', 'Powdercrawl calculations and display rules') },
          {
            heading: t('毎時データの観測時刻', 'Observation times for hourly data'),
            headingLevel: 3,
            paragraphs: [
              t(
                '観測所の最新データ表には、各指標の観測日時を日本時間で表示します。積雪深が「2026年12月3日 10:00 JST」、1時間降雪量が「2026年12月3日 11:00 JST」なら、積雪深は10時時点の値、降雪量は11時までの1時間に降った量です。',
                'The latest station tables show the observation date and time for each metric in Japan Standard Time. For example, snow depth at 10:00 JST on Dec 3, 2026 describes snow on the ground at 10:00. A 1-hour snowfall reading at 11:00 JST on the same day covers the hour ending at 11:00.',
              ),
              t(
                'MCPで積雪深と期間降雪量の観測時刻を確認するには、観測レコードの observedAt を参照します。1時間降雪量には専用の snowfall1h.observedAt があります。期間統計の lastValidObservedAt は、集計に使えた最後の積雪深の観測時刻です。',
                'In MCP responses, use the observation record’s observedAt for snow depth and rolling snowfall totals. Use snowfall1h.observedAt for 1-hour snowfall. For period statistics, lastValidObservedAt gives the time of the last valid snow depth reading used in the calculation.',
              ),
              t(
                '気温・風・相対湿度・日照時間・天気・視程は、同じアメダスの観測時刻の値です。MCPでは weather.observedAt を参照します。',
                'Temperature, wind, relative humidity, sunshine duration, weather and visibility share one AMeDAS observation time. In MCP responses, use weather.observedAt.',
              ),
            ],
          },
          {
            heading: t('日別・シーズン累積の対象日', 'Reporting dates for daily and season data'),
            headingLevel: 3,
            paragraphs: [
              t(
                '日別の値には日本時間の対象日（MCPでは date）が付きます。シーズン累積の集計終了日（endDate）は、その日までの降雪量を合計したことを示します。',
                'Daily values carry their reporting date in Japan (date in MCP responses). The end date for a season total (endDate) is the last day included in the sum.',
              ),
            ],
          },
          {
            heading: t('ランキングの採用条件', 'Which readings count in rankings'),
            headingLevel: 3,
            paragraphs: [
              t(
                '最新の同一観測時刻で、指定期間の降雪量を多い順に並べます。期間は3・6・12・24・48・72時間から選べます。観測から' +
                  comparisonWindowHours * 60 +
                  '分以内で、CSV品質コード8（正常値）と5（準正常値）の数値を採用し、5には注記を付けます。同じ降雪量は同順位です。表示件数の上限で同順位の地点が途切れるときは、表示していない同順位の地点数を示します。',
                'Powdercrawl ranks snowfall totals at the latest common observation time, highest first, for periods of 3, 6, 12, 24, 48 or 72 hours. Numeric readings up to ' +
                  comparisonWindowHours * 60 +
                  ' minutes old with CSV quality code 8 (normal) or 5 (quasi-normal) qualify, with a note for code 5. Equal totals share a rank. When the row limit cuts through a tie, the ranking says how many tied stations it does not show.',
              ),
            ],
          },
          {
            heading: t('3日前・7日前からの積雪深の変化', '3-day and 7-day snow depth changes'),
            headingLevel: 3,
            paragraphs: [
              t(
                'Powdercrawl は最新の基準時刻と、その72時間前・168時間前の積雪深を観測所ごとに比較します。終了時の値から開始時の値を引いてcmで示します。品質8・5の観測値を使用し、品質5には注意を添えます。',
                'Powdercrawl compares snow depth at the latest reference time with snow depth exactly 72 or 168 hours earlier at the same station. The change is the ending depth minus the starting depth in centimetres. Readings with JMA quality code 8 or 5 qualify. Quality 5 carries a caution.',
              ),
              t(
                '保持期間内で開始時と終了時の一方が欠測で、もう一方に有効な観測値がある場合は、欠測側を0 cmと仮定した参考値を示します。「積雪なし」、季節休止、観測なし、品質不足の数値はこの仮定の対象外です。両時点とも欠測なら期間全体の変化量は算出不可です。',
                'For periods within the retention window, if one endpoint is missing and the other has a valid reading, an estimate assumes 0 cm at the missing endpoint. The assumption excludes “No snow on the ground”, seasonal suspensions, inapplicable measurements and numeric readings with insufficient quality. If both endpoints are missing, the change for the full period is unavailable.',
              ),
              t(
                '開始時または終了時が欠測でも、保持期間内の比較で有効な観測値が2時点以上あれば、最初と最後の観測値の差を「観測で確認できた変化」として示します。',
                'When either endpoint is missing, two or more valid readings within the retained comparison period can still show the change between the first and last available observations.',
              ),
            ],
          },
          {
            heading: t('1時間降雪量から求める期間合計', 'Period totals from hourly snowfall'),
            headingLevel: 3,
            paragraphs: [
              t(
                '同じ観測所で、対象期間のすべての時間にAQC 0または1の数値がある場合に合計します。AQC 1を含む場合は注意を添えます。1時間でも欠測や品質基準外の値があれば、その期間の合計は算出できません。',
                'Sum hourly snowfall only when the same station has a numeric reading with AQC 0 or 1 for every hour in the period. A total that includes AQC 1 carries a note. A missing hour or a reading outside those quality criteria makes the total unavailable.',
              ),
              t(
                '時間帯降雪量は、この方法で観測所ごとに合計した値です。期間は開始時刻を含まず、終了時刻を含みます。21時から6時までの合計は、22時から6時までの9回分の観測を足します。開始時刻を省くと終了時刻より前の直近の' +
                  overnightStartHourJst +
                  '時から、終了時刻を省くと全観測所に共通する最新の公開時刻までを合計します。期間は1〜' +
                  maxSnowfallTotalHours +
                  '時間で、保持期間内に限ります。合計は降雪量であり、積雪深の増減ではありません。合計がない観測所は順位から除き、その数を示します。同じ合計は同順位で、表示件数の上限で途切れた同順位の地点数も示します。「内訳」列の「毎時」から、その観測所の同じ期間の毎時観測値を確認できます。',
                'Time-window snowfall is each station’s total by this rule. A period excludes its start hour and includes its end hour, so 21:00 to 06:00 adds the 9 readings for 22:00 through 06:00. Without a start, the period begins at the latest ' +
                  overnightStartHourJst +
                  ':00 JST before its end. Without an end, it ends at the latest hour published for every station. Periods last 1–' +
                  maxSnowfallTotalHours +
                  ' hours within the retention window. The total is snowfall, not the change in snow depth. Rankings leave out stations without a total and report how many. Equal totals share a rank, and when the row limit cuts through a tie, the ranking says how many tied stations it does not show. The “Hourly” link in the Breakdown column shows that station’s hourly readings for the same period.',
              ),
            ],
            links: [l('全国の時間帯降雪量ランキング', 'Time-window snowfall ranking for Japan', snowfallTotalsPath)],
          },
          {
            heading: t('観測状態・時刻・履歴の表示', 'Observation status, timestamps and history'),
            headingLevel: 3,
            paragraphs: [
              t(
                '積雪深が数値のゼロとして報告された場合は「0 cm」、観測値が欠けている場合は「欠測」と表示します。観測していない項目は「観測なし」、季節休止中は「季節休止」と表示します。',
                'A reported snow depth of zero appears as “0 cm”. A missing reading appears as “Missing”. Measurements outside a station’s scope and seasonal suspensions each have their own label.',
              ),
              t(
                'WebページとMarkdownでは観測時刻を日本標準時（JST、UTC+09:00）で表示します。MCPの観測時刻も、2026-12-18T21:00:00+09:00 のようにオフセット付きのJSTで返します。観測時刻は測定の基準、取得時刻は Powdercrawl がデータを取得した時刻、公開時刻は Powdercrawl で配信可能になった時刻です。公開からWebページ、Markdown、MCPの結果に反映されるまで最大' +
                  revisionReuseMs / 1000 +
                  '秒かかります。毎時履歴は直近' +
                  historyLimitDays +
                  '日分を保持し、欠測した時刻も表示します。',
                'Web and Markdown pages show observation times in Japan Standard Time (JST, UTC+09:00). MCP results also give observation times in JST with the offset, such as 2026-12-18T21:00:00+09:00. Observation time is the time the reading refers to. Fetch time is when Powdercrawl retrieved it. Publication time is when it became available on Powdercrawl. Pages, Markdown and MCP results reflect a publication within ' +
                  revisionReuseMs / 1000 +
                  ' seconds. Hourly history covers the most recent ' +
                  historyLimitDays +
                  ' days and shows gaps at the hours when readings are missing.',
              ),
            ],
          },
          {
            id: 'snow-cover',
            heading: t('衛星から見た積雪域', 'Satellite snow cover'),
            paragraphs: [
              t(
                'NASA NSIDC DAAC が配信する NOAA-20 の VIIRS 日次データ（VJ110A1F Version 2、公称375 m）を使います。地図は表示用に投影を変えています。地点の判定は指定した座標を含む元の格子で行います。小さな雪面や樹林下の雪は見えにくく、湖の氷や雲を雪と誤認することがあります。',
                'The map uses NOAA-20 VIIRS daily data from NASA NSIDC DAAC (VJ110A1F Version 2, nominal 375 m). We reproject the map for display and query the original grid cell for a point. Small snow patches and snow under trees may be missed. Clouds and lake ice can resemble snow.',
              ),
              t(
                '正規化積雪指数（CGF_NDSI_Snow_Cover）の格納値が1〜100なら積雪あり、0なら積雪なしと判定します。水域、雲、欠測などは判定不能です。数値から積雪の面積割合、積雪深、降雪量は分かりません。',
                'We report snow for scaled CGF_NDSI_Snow_Cover values of 1–100 and no snow for 0. Water, cloud, missing and other flags leave snow cover unknown. The index gives no snow fraction, depth or snowfall amount.',
              ),
              t(
                '衛星データはUTCの日付です。雲や観測の抜けを過去の観測で補う場合があります。対象日から Cloud_Persistence（0〜254日）を引いた日が観測日です。0なら対象日の観測、255なら観測日不明です。取得日は Powdercrawl がファイルを取得した日です。',
                'Satellite dates are UTC. NASA may use an earlier observation to fill clouds or gaps. Subtract Cloud_Persistence (0–254 days) from the product date to find the observation date. Zero means the same day and 255 means unknown age. The retrieval date is when Powdercrawl fetched the files.',
              ),
            ],
            links: [snowCover, link('NASA NSIDC DAAC · VJ110A1F Version 2', 'https://doi.org/10.5067/2YJ7GZPW2NNB')],
          },
          {
            id: 'weather-map',
            heading: t('降雪・風の地図の見方', 'Reading the snowfall and wind map'),
            paragraphs: [
              t(
                '過去の色は、表示時刻までの3時間に降った雪の量（cm）です。気象庁が観測や気象モデルを使って約5 km四方ごとに推定した値で、観測所の実測値とは異なります。1時間ずつ進めると集計期間が重なるため、各時刻の値は足せません。',
                'Past colours show JMA’s estimate of snowfall (cm) over the three hours ending at the displayed time. Each cell covers roughly 5 km on a side and may differ from station measurements. Consecutive hours overlap, so their totals cannot be added.',
              ),
              t(
                '予報に入ると単位が変わります。降雪水量（mm）はその期間に降る雪をとかしたときの水の深さです。降水量（mm）は雨や雪などを含みます。MSM の格子には降雪水量がありません。モデルを切り替えて比べるときは、対象時刻と集計期間をそろえてください。',
                'The units change at the forecast boundary. Snowfall water equivalent (mm) is the depth of water in the snow expected during the interval. Total precipitation (mm) includes rain and snow. The MSM grid lacks a separate snowfall field. Compare models at the same time and over the same interval.',
              ),
              t(
                '流線は地上10 mの風、等温線は850・700 hPaの気温です。過去は3時間ごとの気象庁メソモデル（MSM）の初期値を使います。解析に基づくモデルの状態で、観測値とは区別します。初期時刻はモデル計算の起点です。対象時刻や取得時刻とは異なります。',
                'Streamlines show wind at 10 m. Contours show temperature at 850 or 700 hPa. Historical overlays use three-hourly JMA MSM initial states based on analyses. An initial state describes the model at the start of its run. Distinguish the run time from the time the data describe and the retrieval time.',
              ),
              t(
                '地図は Open-Meteo のモデル別の格子を日本周辺に切り出して表示します。地点予報とは格子や標高の扱いが異なります。拡大しても個々の斜面や山頂の予報にはなりません。レイヤーによって配信時刻や間隔が異なり、空白はゼロとは限りません。',
                'Powdercrawl extracts regional grids from Open-Meteo. Grid selection and elevation handling can differ from point forecasts. Zooming in does not resolve individual slopes or peaks. Layers can arrive at different times and intervals. A blank area can mean missing data.',
              ),
            ],
            links: [
              ...weatherMap,
              link(t('気象庁「今後の雪」', 'JMA snowfall analysis'), 'https://www.jma.go.jp/bosai/snow/'),
              link('Open-Meteo · AWS Open Data', 'https://registry.opendata.aws/open-meteo/'),
              link(t('地理院タイル', 'GSI tiles'), 'https://maps.gsi.go.jp/development/ichiran.html#hillshademap'),
            ],
          },
          {
            id: 'forecast',
            heading: t('Open-Meteo の地点予報', 'Open-Meteo point forecasts'),
            paragraphs: [
              t(
                '予報は Open-Meteo から取得したモデル別の値です。Powdercrawl は予報値の補正、合算、モデル間の平均を行いません。モデルや項目によっては値がありません。欠けた値はゼロと区別します。',
                'Powdercrawl shows the individual model forecasts from Open-Meteo without adjusting, adding up or averaging the values. A model may lack a value for an hour or variable. A missing value is unknown.',
              ),
              t(
                '日別降雪量（cm）は、Open-Meteo が日本時間の暦日ごとに提供する合計値です。負の値もそのまま示します。MCP では data.daily.time の各日付に対応する snowfall_sum を参照してください。',
                'Daily snowfall (cm) is the total Open-Meteo supplies for each calendar day in JST. Negative values are preserved. In MCP, match snowfall_sum to the dates in data.daily.time.',
              ),
              t(
                '予報の対象時刻は日本時間です。たとえば9時の降雪量（cm）と降水量（mm）は直前の1時間分、積雪深（m）は9時時点の予報です。観測所の積雪深は cm で示します。',
                'Forecast times are in JST. At 09:00, snowfall (cm) and precipitation (mm) cover the preceding hour. Forecast snow depth (m) refers to 09:00 itself. Station snow depth uses cm.',
              ),
              t(
                '総雲量（%）は予報対象時刻に雲が覆う面積の割合です。Open-Meteo の高度の目安は、下層雲量が約3 kmまで（霧を含む）、中層雲量が約3〜8 km、上層雲量が約8 km以上です。層の区切りや算出方法はモデルによって異なる場合があります。',
                'Total cloud cover (%) is the fraction of the area covered by cloud at the forecast hour. Open-Meteo gives approximate heights for low clouds and fog (up to 3 km), mid-level clouds (3–8 km) and high clouds (8 km and above). Layer boundaries and calculation methods can vary by model.',
              ),
              t(
                '雲は上下に重なるため、総雲量と各層の雲量は単純に足し引きできません。雪がやんでも雲が残ることがあります。雲量だけでは雲の厚さや日射の強さは分かりません。特定の斜面が雲の中にあるか、どれほどの視程があるかも判断できません。',
                'Cloud layers can overlap, so you cannot calculate total or layer cover by simple addition or subtraction. Clouds can linger after snowfall ends. Cloud cover alone cannot tell you how thick the clouds are, how much sunlight reaches the ground, whether a slope is in cloud or how far you can see there.',
              ),
              t(
                '上空の気温予報（℃）は、各時刻に気圧が850、700、500 hPaとなる高さでの気温です。高さの目安はそれぞれ約1,500 m、約3,000 m、約5,600 mで、場所や時刻によって変わります。寒気の流入を調べるときは、同じモデル、同じ気圧面で気温の推移を見てください。',
                'Temperatures aloft (°C) apply at the forecast hour. The 850, 700 and 500 hPa levels are roughly 1,500, 3,000 and 5,600 m above sea level, respectively. Their heights vary with location and time. To look for incoming cold air, follow the temperature at the same pressure level over time within each model.',
              ),
              t(
                '取得時刻は Powdercrawl が各モデルの予報を受け取った時刻です。モデルごとに予報を一時保存して更新するため、取得時刻が異なることがあります。同じリンクを開いても、予報が更新されると値が変わることがあります。',
                'The retrieval time shows when Powdercrawl fetched each forecast. Powdercrawl caches and refreshes each model separately, so retrieval times can differ. The same link can show different values after an update.',
              ),
              t(
                'Open-Meteo は予報格子を選び、標高に応じた補正を行います。各モデルの格子座標と標高を表の上に示します。格子の中心は指定地点から数km離れることがあり、山頂や斜面では予報と実際の気象に大きな差が出る場合があります。',
                'Open-Meteo selects a weather grid cell and accounts for elevation. Each table shows the model’s grid location and returned elevation above the forecast values. The grid center may be kilometres from the requested point. Conditions on a slope or summit can differ greatly from the forecast.',
              ),
            ],
            links: [
              link('Open-Meteo', 'https://open-meteo.com/'),
              link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
              link(t('予報項目の定義（英語）', 'Forecast variable definitions'), 'https://open-meteo.com/en/docs'),
            ],
          },
          ...(avalanche
            ? [
                {
                  id: 'avalanche',
                  heading: t('日本雪崩ネットワーク（JAN）の雪崩危険度', 'Japan Avalanche Network (JAN) danger ratings'),
                  paragraphs: [
                    t(
                      'JAN は発表時点の積雪と雪崩の状況を地域ごとに評価します。将来の雪崩の発生を予測・保証するものではありません。検索地点は発表区域を探すために使います。個別の斜面やスキー場内の危険度は示していません。',
                      'JAN assesses backcountry snow and avalanche conditions for a region at the time of issue. These ratings cannot predict or guarantee whether an avalanche will occur. A location search identifies the region. The ratings do not cover individual slopes or ski resort terrain.',
                    ),
                    t(
                      'アルパイン・森林限界・森林帯の3つの標高帯を確認してください。「評価なし」はその標高帯に評価がないことを示し、危険度が低いという意味ではありません。発表日の22時（日本時間）に表示を終了します。',
                      'Check all three elevation bands. “No Rating” means that JAN has not rated the band. It does not mean low danger. Ratings expire at 22:00 JST on the day of issue.',
                    ),
                    t(
                      '危険度は雪崩情報の一部です。表示の横にあるリンクから JAN の詳しい雪崩情報を必ず確認してください。',
                      'The ratings are only part of the avalanche information. Follow the link beside them to read the full JAN bulletin.',
                    ),
                  ],
                  links: [avalanche],
                },
              ]
            : []),
        ],
      };
    case '/terms':
      return termsPage(lang, webEnabled(env));
    case '/privacy':
      return privacyPage(lang);
    default:
      return null;
  }
}
