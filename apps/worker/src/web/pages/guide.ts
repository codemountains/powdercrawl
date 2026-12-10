import { jma } from '@powdercrawl/snow-data/jma/source';
import {
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  defaultNearbyRadiusKm,
  defaultResultLimit,
  defaultSnowfallHours,
  defaultStatisticsHours,
  maxNearbyRadiusKm,
  maxResultLimit,
} from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../../env';
import { homeChatContent, homeChatSections } from '../home/chat';
import { homeFaqContent } from '../home/faq';
import {
  type Locale,
  link,
  localPath,
  type Page,
  rankingPath,
  type Section,
  statusPageUrl,
  translator,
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
  const regions = l('地域を選ぶ', 'Browse regions', '/regions');
  const mcp = l('MCPの接続手順', 'MCP connection guide', '/docs/mcp');
  const amedas = link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/');
  const methodology = l('指標と品質', 'Metrics and quality', '/methodology');
  switch (path) {
    case '/': {
      const chat = homeChatContent(lang);
      const faq = homeFaqContent(lang);
      const titleLines: [string, string] = ['Find your next ', 'powder day.'];
      const descriptionLines =
        lang === 'ja'
          ? [['新雪は、どこに何cm降った？'], ['AI エージェントに聞けば、', '滑りたい場所が', 'すぐ見つかる。']]
          : [
              ['How many centimeters of fresh snow fell, and where?'],
              ['Ask your AI agent to quickly find a spot you’ll want to ski or ride.'],
            ];
      const agentSkillUrl = origin + agentSkillPath;
      const agentUrls = {
        chatgpt: env.CHATGPT_URL,
        claude: env.CLAUDE_URL,
        muse: lang === 'ja' ? env.MUSE_URL_JA : env.MUSE_URL_EN,
      };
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
        prompt:
          t('次の手順書を読み、記載の手順に従ってください。', 'Read the guide below and follow its instructions.') +
          '\n' +
          agentSkillUrl,
      };
      const webMcpPrompt =
        t(
          '次の手順書を読み、WebMCP の手順に従ってください。',
          'Read the guide below and follow the WebMCP instructions.',
        ) +
        '\n' +
        agentSkillUrl;
      const stationSearch = {
        label: 'STATION SEARCH',
        headline: ['Look up snow data', 'for any', 'station.'] as const,
        descriptionPhrases:
          lang === 'ja'
            ? ['観測所名・地名で', '検索すると、', '積雪深と降雪量の', '最新値や推移を', '確認できます。']
            : [
                'Search by station name or place to see its latest snow depth and snowfall, plus hourly and daily history.',
              ],
        // Stations near major ski areas. Each English name is the station's own, so typing it finds the station.
        queryExamples: [
          t('白馬', 'Hakuba'),
          t('倶知安', 'Kutchan'),
          t('関山', 'Sekiyama'),
          t('菅平', 'Sugadaira'),
          t('富良野', 'Furano'),
        ],
      };
      return {
        home: { titleLines, descriptionLines, agentUrls, webMcpPrompt, chat, gettingStarted, stationSearch, faq },
        title: titleLines.join(''),
        description: descriptionLines.map((line) => line.join('')).join(t('', ' ')),
        sections: [
          ...homeChatSections(chat, lang),
          {
            heading: gettingStarted.label,
            paragraphs: [
              gettingStarted.headline.join(' '),
              gettingStarted.instructionSteps.flat().join(''),
              gettingStarted.prompt,
            ],
          },
          {
            heading: stationSearch.label,
            paragraphs: [stationSearch.headline.join(' '), stationSearch.descriptionPhrases.join('')],
            links: [stations],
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
    case '/docs':
      return {
        title: t('Powdercrawlの使い方', 'Using Powdercrawl'),
        description: t(
          '行き先の近くにある観測所を探し、積雪深の推移や周辺の降雪量を調べられます。',
          'Find a station near your destination and check how snow depth and snowfall have changed.',
        ),
        sections: [
          {
            heading: t('観測所から調べる', 'Start with a station'),
            paragraphs: [
              t(
                'トップページでは観測所名や番号、地域名、所在地から観測所を検索できます。たとえば「妙高」で検索すると、妙高市にある関山が見つかります。降水量を観測する地点では、期間ごとの降水量と当日の累計を確認できます。積雪観測所では最新の積雪深とその3日前・7日前からの変化、直近1・3・6・12・24・48・72時間の降雪量を確認できます。気温・風の観測地点では各正時の観測値と、対象日の最高・最低気温、最大風速・最大瞬間風速も確認できます。シーズン累積降雪量には気象庁の起算日と集計終了日を添えます。毎時履歴は最大' +
                  historyLimitDays +
                  '日、日別履歴は最大' +
                  dailyHistoryLimitDays +
                  '日まで確認できます。',
                'Use the homepage to search by station name, number, region or Japanese address. Precipitation stations show rolling totals and the accumulation for the reporting day. Snow stations show the latest snow depth, how it has changed over 3 and 7 days, and snowfall over the preceding 1, 3, 6, 12, 24, 48 and 72 hours. Temperature and wind stations also show hourly readings and reporting-day extremes. Season totals include JMA’s reporting dates. Browse up to ' +
                  historyLimitDays +
                  ' days of hourly readings or ' +
                  dailyHistoryLimitDays +
                  ' days of daily observations.',
              ),
            ],
            links: [stations, regions],
          },
          {
            heading: t('降雪量を比べる', 'Compare snowfall'),
            paragraphs: [
              t(
                '全国または地域のランキングから、同じ基準時刻の降雪量を比較できます。',
                'Use national and regional rankings to compare snowfall at the same reference time.',
              ),
            ],
            links: [rankings, methodology],
          },
          {
            heading: t('AIで読む', 'Read with AI'),
            paragraphs: [
              t(
                '観測所を探すには、ホームの「Powdercrawl に接続」で「WebMCP で接続」を選びます。コピーした指示文を WebMCP 対応のブラウザエージェントに貼り付けてください。ホームを開いたまま「白馬の観測所を探して」と頼むと、候補と観測所ページへのリンクが返ります。',
                'To find a station, choose “Connect Powdercrawl” on the home page, then “Connect with WebMCP”. Paste the prompt into a browser agent that supports WebMCP. Keep the home page open and ask “Find stations in Hakuba” for a list of matches and links to their pages.',
              ),
              t(
                'AIクライアントから最新の観測値や履歴を調べたり、降雪量を比較したりするには、PowdercrawlのリモートMCPサーバーに接続してください。',
                'Connect your AI client to the Powdercrawl remote MCP server to look up current observations, explore station history or compare snowfall.',
              ),
              t(
                '特定のデータページをAIに渡すには、ページ末尾の「このページの Markdown 版」のリンクを使います。URLのパスに .md を付けるか、Accept: text/markdown を指定しても取得できます。観測値を引用するときは、観測所名、観測時刻または対象日、値と単位、出典、該当ページのURLを添えてください。',
                'To share a specific data page with an AI, use the “Markdown version of this page” link at its end. You can also append .md to the URL path or send Accept: text/markdown. When citing a reading, include the station, observation time or reporting date, value and unit, source and page URL.',
              ),
            ],
            links: [
              l('ホームで観測所を探す', 'Find a station on the home page', '/'),
              mcp,
              link(
                t(
                  'ChatGPT デスクトップで Site tools を使う（OpenAI）',
                  'Use site tools in the ChatGPT desktop app (OpenAI)',
                ),
                'https://learn.chatgpt.com/docs/webmcp',
              ),
            ],
          },
        ],
      };
    case '/docs/mcp':
      return {
        title: t('MCP接続手順', 'Connect via MCP'),
        description: t(
          'Streamable HTTPに対応したAIクライアントから、登録不要で観測データを照会できます。',
          'Connect a Streamable HTTP MCP client to query observations without an account.',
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
                      '日',
                    'Get hourly snow, precipitation, temperature, wind and reporting-day extremes. Where a station observes them, compare snowfall with relative humidity, sunshine duration, weather and visibility for the same hour (default ' +
                      defaultHistoryHours +
                      ' hours, maximum ' +
                      historyLimitHours +
                      '), or set interval to daily for daily snow maxima and precipitation totals (days defaults to ' +
                      dailyHistoryDefaultDays +
                      ', maximum ' +
                      dailyHistoryLimitDays +
                      ')',
                  ),
                ],
                [
                  'get_rankings',
                  t(
                    '全国・地方・都道府県で降雪量の順位を調べる。期間は3・6・12・24・48・72時間から選択（既定' +
                      defaultSnowfallHours +
                      '時間）。既定' +
                      defaultResultLimit +
                      '件、最大' +
                      maxResultLimit +
                      '件',
                    'Rank stations nationwide or by region or prefecture using snowfall for 3, 6, 12, 24, 48 or 72 hours (default ' +
                      defaultSnowfallHours +
                      ' hours, ' +
                      defaultResultLimit +
                      ' results, maximum ' +
                      maxResultLimit +
                      ')',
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
              ],
            },
          },
          {
            heading: t('質問の例', 'Example questions'),
            paragraphs: [
              t(
                '白馬の直近3時間の降雪量を1時間ごとに教えて。',
                'How much snow fell in each of the last three hours at Hakuba?',
              ),
              t(
                '白馬と関山の過去6時間の降雪量を比べて。',
                'Compare snowfall over the past six hours at Hakuba and Sekiyama.',
              ),
              t(
                '長野県の標高1,000 m以上の観測所で、過去24時間の降雪量が5 cm以上の地点は？',
                'Which stations in Nagano Prefecture at or above 1,000 m recorded at least 5 cm of snowfall over the past 24 hours?',
              ),
            ],
            links: [stations, rankings],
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
          '気象庁は積雪深・降雪量・降水量・気温・風の観測値と品質情報を公表しています。Powdercrawlは各指標の観測時刻や対象日を示し、積雪深の変化や降雪量の順位を求めます。',
          'The Japan Meteorological Agency (JMA) publishes snow, precipitation, temperature and wind observations with quality information. Powdercrawl gives the observation time or reporting date for each metric, calculates changes in snow depth and ranks stations by snowfall.',
        ),
        sections: [
          { heading: t('気象庁が公表する観測値と品質情報', 'JMA observations and quality information') },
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
          { heading: t('Powdercrawlの計算・表示ルール', 'Powdercrawl calculations and display rules') },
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
                  '分以内で、CSV品質コード8（正常値）と5（準正常値）の数値を採用し、5には注記を付けます。同じ降雪量は同順位です。',
                'Powdercrawl ranks snowfall totals at the latest common observation time, highest first, for periods of 3, 6, 12, 24, 48 or 72 hours. Numeric readings up to ' +
                  comparisonWindowHours * 60 +
                  ' minutes old with CSV quality code 8 (normal) or 5 (quasi-normal) qualify, with a note for code 5. Equal totals share a rank.',
              ),
            ],
          },
          {
            heading: t('3日前・7日前からの積雪深の変化', '3-day and 7-day snow depth changes'),
            headingLevel: 3,
            paragraphs: [
              t(
                'Powdercrawlは最新の基準時刻と、その72時間前・168時間前の積雪深を観測所ごとに比較します。終了時の値から開始時の値を引いてcmで示します。品質8・5の観測値を使用し、品質5には注意を添えます。',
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
            ],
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
                'WebページとMarkdownでは時刻を日本標準時（JST、UTC+09:00）で表示します。観測時刻は測定の基準、取得時刻はPowdercrawlがデータを取得した時刻、公開時刻はPowdercrawlで配信可能になった時刻です。毎時履歴は直近' +
                  historyLimitDays +
                  '日分を保持し、欠測した時刻も表示します。',
                'Web and Markdown pages show times in Japan Standard Time (JST, UTC+09:00). Observation time is the time the reading refers to. Fetch time is when Powdercrawl retrieved it. Publication time is when it became available on Powdercrawl. Hourly history covers the most recent ' +
                  historyLimitDays +
                  ' days and shows gaps at the hours when readings are missing.',
              ),
            ],
          },
        ],
      };
    case '/terms':
      return termsPage(lang);
    case '/privacy':
      return privacyPage(lang);
    default:
      return null;
  }
}
