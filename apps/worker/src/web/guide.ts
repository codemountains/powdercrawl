import { jma } from '@powdercrawl/snow-data/jma/source'
import { homeChatContent, homeChatSections } from './home-chat'
import { homeFaqContent } from './home-faq'
import { link, localPath, rankingPath, type Locale, type Page, type Section } from './model'

export const guidePaths = ['/', '/docs', '/docs/mcp', '/methodology', '/terms', '/privacy']
export const agentSkillPath = '/agent-onboarding/SKILL.md'

export function guide(path: string, lang: Locale, origin: string): Page | null {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const l = (ja: string, en: string, target: string) => link(t(ja, en), localPath(target, lang))
  const rankings = l('過去24時間の降雪量ランキング', '24-hour snowfall ranking', rankingPath)
  const stations = l('観測所一覧', 'Station directory', '/stations')
  const regions = l('地域を選ぶ', 'Browse regions', '/regions')
  const mcp = l('MCPの接続手順', 'MCP connection guide', '/docs/mcp')
  const amedas = link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/')
  const methodology = l('指標と品質', 'Metrics and quality', '/methodology')
  switch (path) {
    case '/': {
      const chat = homeChatContent(lang)
      const faq = homeFaqContent(lang)
      const titleLines: [string, string] = ['Find your next ', 'powder snow.']
      return {
        home: { titleLines, chat, faq },
        title: titleLines.join(''),
        description: t('日本のどこに、どれだけ雪が降ったか。気象庁の観測所で積雪深と降雪量を調べられます。', 'Find where fresh snow has fallen across Japan. Explore hourly snow depth and snowfall from JMA stations.'),
        sections: [
          ...homeChatSections(chat, lang),
          { heading: faq.heading },
          ...faq.groups.flatMap<Section>(group => [
            { heading: group.title, headingLevel: 3 },
            ...group.items.map<Section>(item => ({
              heading: item.question, headingLevel: 4,
              paragraphs: [item.answer], links: item.link ? [item.link] : [],
            })),
          ]),
        ],
      }
    }
    case '/docs':
      return {
        title: t('Powdercrawlの使い方', 'Using Powdercrawl'),
        description: t('行き先の近くにある観測所を探し、積雪の推移や周辺の降雪量を調べられます。', 'Find a station near your destination and check how snow depth and snowfall have changed.'),
        sections: [
          { heading: t('観測所から調べる', 'Start with a station'), paragraphs: [t('トップページでは観測所名や番号、地域名、所在地から観測所を検索できます。たとえば「妙高」で検索すると、妙高市にある関山が見つかります。地点ページでは最新の積雪深とその3日前・7日前からの変化、直近1・3・6・12・24・48・72時間の降雪量を確認できます。シーズン累積降雪量には気象庁の起算日と集計終了日を添えます。毎時履歴は最大14日、日別履歴は最大30日まで確認できます。', 'Use the homepage to search by station name, number, region or Japanese address. Each station page shows the latest snow depth, how it has changed over 3 and 7 days, and snowfall over the preceding 1, 3, 6, 12, 24, 48 and 72 hours. Season totals include JMA’s reporting dates. Browse up to 14 days of hourly readings or 30 days of daily maxima.')], links: [stations, regions] },
          { heading: t('降雪量を比べる', 'Compare snowfall'), paragraphs: [t('全国または地域のランキングから、同じ基準時刻の降雪量を比較できます。', 'Use national and regional rankings to compare snowfall at the same reference time.')], links: [rankings, methodology] },
          { heading: t('AIで読む', 'Read with AI'), paragraphs: [t('データページのURLに .md を付けるか、Accept: text/markdown を指定するとMarkdownで取得できます。引用には観測所名、観測時刻、単位、出典とページのURLを添えてください。', 'Append .md to a data page URL or send Accept: text/markdown. Cite the station, observation time, unit, source and page URL.')], links: [mcp] },
        ],
      }
    case '/docs/mcp':
      return {
        title: t('MCP接続手順', 'Connect via MCP'),
        description: t('Streamable HTTPに対応したAIクライアントから、登録不要で観測データを照会できます。', 'Connect a Streamable HTTP MCP client to query observations without an account.'),
        sections: [
          { heading: t('接続先', 'Connection'), paragraphs: [t('クライアントでリモートMCPサーバーを追加し、次のURLとStreamable HTTPを指定してください。認証方式は「なし」を選びます。', 'Add a remote MCP server in your client, enter the URL below, select the Streamable HTTP transport and choose no authentication.'), origin + '/mcp'],
            links: [link(t('AIエージェント向けの利用手順（英語のSKILL.md）', 'Instructions for AI agents (SKILL.md)'), agentSkillPath)] },
          { heading: t('読み取り専用ツール', 'Read-only tools'), table: {
            headers: ['Tool', t('用途', 'Use')],
            rows: [
              ['search_stations', t('名前・番号・地域・所在地から観測所を探す', 'Find stations by name, number, region or Japanese address')],
              ['find_nearby_stations', t('指定した緯度・経度から近い順に観測所を探す。検索半径は既定50 km、最大200 km', 'Find stations nearest to the supplied coordinates within a radius of 50 km by default, up to 200 km')],
              ['get_latest_observations', t('積雪深と3日前・7日前からの変化、直近1・3・6・12・24・48・72時間の公式降雪量、シーズン累積降雪量を確認する', 'Read snow depth, its 3-day and 7-day changes, official snowfall for 1, 3, 6, 12, 24, 48 and 72 hours, and the season total')],
              ['get_observation_history', t('各時刻の1時間降雪量を含む毎時値を取得する（既定72時間、最大336時間）。interval に daily を指定すると日別値を取得でき、days は既定7日・最大30日', 'Get hourly readings including 1-hour snowfall (default 72 hours, maximum 336), or set interval to daily for daily maxima (days defaults to 7, maximum 30)')],
              ['get_rankings', t('全国・地方・都道府県で公式降雪量の順位を調べる。期間は3・6・12・24・48・72時間から選択（既定24時間）。既定20件、最大100件', 'Rank stations nationwide or by region or prefecture using official snowfall for 3, 6, 12, 24, 48 or 72 hours (default 24 hours, 20 results, maximum 100)')],
              ['compare_stations', t('指定した2〜10地点の積雪深と期間降雪量を同一時刻で比較する', 'Compare snow depth and rolling snowfall for 2–10 selected stations at a common observation time')],
              ['get_statistics', t('1地点の積雪深の最小・最大・平均と、有効な観測数・充足率を調べる。対象は直近1〜336時間（既定168時間）', 'Get minimum, maximum and mean snow depth, the valid observation count and coverage at one station over the last 1–336 hours (default 168)')],
              ['search_observations', t('地域、標高、積雪深、期間降雪量を組み合わせて観測所を絞り込み、降雪量または積雪深で並べる', 'Filter stations by region, elevation, snow depth and rolling snowfall, then sort by snowfall or snow depth')],
            ],
          } },
          { heading: t('質問の例', 'Example questions'), paragraphs: [t('白馬の直近3時間の降雪量を1時間ごとに教えて。', 'How much snow fell in each of the last three hours at Hakuba?'), t('白馬と関山の過去6時間の降雪量を比べて。', 'Compare snowfall over the past six hours at Hakuba and Sekiyama.'), t('長野県の標高1,000 m以上の観測所で、過去24時間の降雪量が5 cm以上の地点は？', 'Which stations in Nagano Prefecture at or above 1,000 m recorded at least 5 cm of snowfall over the past 24 hours?')], links: [stations, rankings] },
        ],
      }
    case '/methodology':
      return {
        title: t('指標と品質', 'Metrics and quality'),
        description: t('気象庁は積雪深・降雪量の値と品質情報を公表しています。Powdercrawlはこれらを使って、データの鮮度を表示し、積雪深の変化や降雪量の順位を求めます。', 'The Japan Meteorological Agency (JMA) publishes snow depth, snowfall and quality information. Powdercrawl uses these data to show how recent each reading is, calculate changes in snow depth and rank stations by snowfall.'),
        sections: [
          { heading: t('気象庁が公表する観測値と品質情報', 'JMA observations and quality information') },
          { heading: t('積雪深と降雪量', 'Snow depth and snowfall'), headingLevel: 3, paragraphs: [
            t('積雪深は観測時刻に地面を覆う雪の深さです。1時間降雪量と24時間降雪量は、それぞれ観測時刻までの1時間、24時間に降った雪の深さです。単位はいずれもcmです。', 'Snow depth measures the snow on the ground at the observation time. The 1-hour and 24-hour snowfall totals measure how much snow fell during each period ending at that time. All three values are in centimetres.'),
            t('日最深積雪は、その日の積雪深の最大値です。24時間降雪量の日最大値は、その日の1時から24時までの各正時における24時間降雪量のうち、最も大きい値です。集計区間が前日にまたがることもあります。シーズン累積降雪量は、気象庁が示す起算日から集計終了日までの降雪量の合計です。', 'Daily maximum snow depth is the greatest depth recorded that day. Daily maximum 24-hour snowfall is the largest 24-hour total ending on the hour from 01:00 through 24:00 that day. The 24-hour window can extend into the previous day. Season snowfall is the total from JMA’s stated start date through its reporting end date.'),
            t('気象台などで積雪が観測されなかった場合、気象庁は積雪深を「--」と記録します。一部の地点では、積雪が1 cm未満の場合にもこの記号を使います。', 'At meteorological observatories, JMA may record “--” when no snow cover is observed. Some stations also use this symbol for snow cover under 1 cm.'),
          ], links: [link(t('気象庁「雪の状況」集計方法と凡例', 'JMA snow measurements and symbols'), jma + 'snc_rct/legend.html')] },
          { heading: t('気象庁CSVの品質コード', 'JMA CSV quality codes'), headingLevel: 3, table: {
            headers: [t('コード', 'Code'), t('意味', 'Meaning')],
            rows: [
              ['8', t('正常値', 'Normal')], ['5', t('準正常値', 'Quasi-normal')], ['4', t('資料不足値', 'Insufficient data')],
              ['3', t('疑問値', 'Questionable')], ['2', t('利用不適値', 'Unsuitable')],
              ['1', t('資料なし・未報告', 'Absent or unreported')], ['0', t('統計しない', 'Not calculated')],
            ],
          }, links: [link(t('気象庁のCSV品質情報', 'JMA CSV quality definitions'), jma + 'docs/csv_dl_format_remark.html')] },
          { heading: t('アメダスの1時間降雪量の品質', 'AMeDAS quality flags for 1-hour snowfall'), headingLevel: 3, paragraphs: [
            t('アメダスの1時間降雪量には品質フラグ（AQC）が付きます。AQC 0は正常値、1は準正常値、4は資料不足値です。', 'AMeDAS assigns a quality flag (AQC) to each 1-hour snowfall reading. AQC 0 means normal, 1 means quasi-normal and 4 means insufficient data.'),
          ], links: [amedas] },
          { heading: t('降雪量CSVの更新時刻', 'When JMA updates its snowfall CSV'), headingLevel: 3, paragraphs: [
            t('気象庁は当日の降雪量CSVを1時間ごとに更新します。毎時00分の観測分が掲載されるのは、その時間の50分過ぎです。', 'JMA updates the current day’s snowfall CSV hourly. Each update appears after 50 minutes past the hour and contains observations from the start of that hour.'),
          ], links: [link(t('気象庁のCSV更新時間', 'JMA CSV update schedule'), jma + 'docs/csv_dl_readme.html')] },
          { heading: t('Powdercrawlの計算・表示ルール', 'Powdercrawl calculations and display rules') },
          { heading: t('毎時データの鮮度', 'Freshness of hourly data'), headingLevel: 3, paragraphs: [
            t('Powdercrawlは観測時刻からの経過時間で鮮度を判定します。90分以内は「通常」、90分を超えて120分以内は「遅延」、120分を超えると「期限切れ」と表示します。', 'Powdercrawl measures freshness from the observation time. An hourly reading is “fresh” for up to 90 minutes, “delayed” after 90 minutes through 120 minutes, and “stale” after 120 minutes.'),
            t('たとえば9:40に表示されている最新値が8:00観測分なら、観測から100分たっているため「遅延」と表示します。気象庁が予定どおりに更新していても、この表示になることがあります。', 'For example, if the latest reading at 09:40 was observed at 08:00, it is 100 minutes old and Powdercrawl labels it “delayed”. This can happen even when JMA updates on schedule.'),
          ] },
          { heading: t('日別データの鮮度', 'Freshness of daily data'), headingLevel: 3, paragraphs: [
            t('データの日付が基準日と同じなら「通常」、1日前なら「遅延」、それ以前なら「期限切れ」と表示します。日別履歴の基準日は、日本時間で直近の完了日です。シーズン累積の基準日は、毎朝5:15（日本時間）に前日分へ切り替えます。', 'Daily values are “fresh” for the expected reporting date, “delayed” for the day before it and “stale” for earlier dates. Daily history uses the most recently completed day in Japan. For season totals, Powdercrawl advances the expected date to the previous day at 05:15 JST each morning.'),
          ] },
          { heading: t('ランキングの採用条件', 'Which readings count in rankings'), headingLevel: 3, paragraphs: [
            t('最新の同一観測時刻で、指定期間の公式降雪量を多い順に並べます。期間は3・6・12・24・48・72時間から選べます。CSV品質コード8（正常値）と5（準正常値）の数値を採用し、5には注記を付けます。同じ降雪量は同順位です。「遅延」の値も順位に含めます。欠測・期限切れ・品質基準外の値は除外します。', 'Powdercrawl ranks official snowfall totals at the latest common observation time, highest first, for periods of 3, 6, 12, 24, 48 or 72 hours. Readings with CSV quality code 8 (normal) or 5 (quasi-normal) qualify, with a note for code 5. Equal totals share a rank. Delayed readings qualify. Missing or stale readings and other quality codes are excluded.'),
          ] },
          { heading: t('3日前・7日前からの積雪深の変化', '3-day and 7-day snow depth changes'), headingLevel: 3, paragraphs: [
            t('Powdercrawlは最新の基準時刻と、その72時間前・168時間前の積雪深を観測所ごとに比較します。終了時の値から開始時の値を引いてcmで示します。品質8・5の観測値を使用し、品質5には注意を添えます。', 'Powdercrawl compares snow depth at the latest reference time with snow depth exactly 72 or 168 hours earlier at the same station. The change is the ending depth minus the starting depth in centimetres. Readings with JMA quality code 8 or 5 qualify. Quality 5 carries a caution.'),
            t('保持期間内で開始時と終了時の一方が欠測で、もう一方に有効な観測値がある場合は、欠測側を0 cmと仮定した参考値を示します。「現象なし」、季節休止、観測対象外、品質不足の数値はこの仮定の対象外です。両時点とも欠測なら期間全体の変化量は算出不可です。', 'For periods within the retention window, if one endpoint is missing and the other has a valid reading, an estimate assumes 0 cm at the missing endpoint. The assumption excludes “No snow phenomenon”, seasonal suspensions, inapplicable measurements and numeric readings with insufficient quality. If both endpoints are missing, the change for the full period is unavailable.'),
            t('開始時または終了時が欠測でも、保持期間内の比較で有効な観測値が2時点以上あれば、最初と最後の実測値の差を「観測で確認できた変化」として示します。', 'When either endpoint is missing, two or more valid readings within the retained comparison period can still show the change between the first and last available observations.'),
          ] },
          { heading: t('1時間降雪量から求める期間合計', 'Period totals from hourly snowfall'), headingLevel: 3, paragraphs: [
            t('同じ観測所で、対象期間のすべての時間にAQC 0または1の数値がある場合に合計します。AQC 1を含む場合は注意を添えます。1時間でも欠測や品質基準外の値があれば、その期間の合計は算出できません。', 'Sum hourly snowfall only when the same station has a numeric reading with AQC 0 or 1 for every hour in the period. A total that includes AQC 1 carries a note. A missing hour or a reading outside those quality criteria makes the total unavailable.'),
          ] },
          { heading: t('観測状態・時刻・履歴の表示', 'Observation status, timestamps and history'), headingLevel: 3, paragraphs: [
            t('積雪深の「--」は「現象なし」、有効な数値として報告されたゼロは「0 cm」と表示します。欠測・観測対象外・季節休止は、それぞれの状態を表示します。', 'Powdercrawl displays the snow depth symbol “--” as “No snow phenomenon” and a valid numeric zero as “0 cm”. Missing observations, measurements outside a station’s scope and seasonal suspensions each have their own label.'),
            t('時刻は日本標準時（JST、UTC+09:00）で表示します。観測時刻は測定の基準、取得時刻はPowdercrawlがデータを取得した時刻、公開時刻はPowdercrawlで配信可能になった時刻です。毎時履歴は直近14日分を保持し、欠測した時刻も表示します。', 'All times use Japan Standard Time (JST, UTC+09:00). Observation time is the time the reading refers to. Fetch time is when Powdercrawl retrieved it. Publication time is when it became available on Powdercrawl. Hourly history covers the most recent 14 days and shows gaps at the hours when readings are missing.'),
          ] },
        ],
      }
    case '/terms':
      return {
        title: t('利用条件', 'Terms of use'),
        description: t('PowdercrawlのWeb・MCPは無料で利用できます。', 'Powdercrawl provides free access to its web pages and MCP tools.'),
        sections: [
          { heading: t('データの出典と加工', 'Source and processing'), paragraphs: [t('気象庁の「最新の気象データ」と「アメダス」の観測値をPowdercrawlが正規化し、観測所別の時系列とランキングに加工して提供しています。再利用時は気象庁の利用条件に従い、出典の名称とURL、加工した場合はその旨を明記してください。', 'Powdercrawl normalizes JMA observations into station histories and rankings. When reusing JMA material, follow its terms, credit the source and URL, and describe any modifications.')], links: [link(t('気象庁ホームページの利用規約', 'JMA terms of use'), 'https://www.jma.go.jp/jma/kishou/info/coment.html'), link(t('最新の気象データ', 'JMA observations'), jma), amedas] },
          { heading: t('現地での判断', 'Using the observations'), paragraphs: [t('値は各観測所での記録です。斜面や山頂の雪質、雪崩リスク、滑走の安全性、リフトやスキー場の営業状況を保証するものではありません。行き先の最新情報と現地の状況をご確認ください。', 'Each value describes its observation site. It offers no guarantee of slope conditions, avalanche risk, safe travel, resort operations or lift availability. Check current local information before heading out.')] },
        ],
      }
    case '/privacy':
      return {
        title: t('プライバシー', 'Privacy'),
        description: t('観測所の検索とデータの閲覧に、アカウントや個人プロフィールは必要ありません。', 'Station searches and observation data are available without an account or personal profile.'),
        sections: [
          { heading: t('観測データの照会', 'Observation queries'), paragraphs: [
            t('ChatGPTなどのMCPクライアントは、使うツールに応じて、観測所名・番号、地域名、期間などの検索条件をPowdercrawlに送ります。近くの観測所を探すときは、指定した緯度・経度と検索半径を送ります。Powdercrawlはこれらの条件で公開観測データを検索し、結果をクライアントに返します。', 'MCP clients such as ChatGPT send Powdercrawl the search criteria used by the selected tool, such as a station name or number, region and time period. For a nearby-station search, the client sends the supplied coordinates and search radius. Powdercrawl uses these inputs to look up public observations and returns the results to the client.'),
            t('氏名やメールアドレスを入力する必要はありません。Powdercrawlは広告を配信せず、行動分析用Cookieも使用しません。', 'You can use Powdercrawl without providing your name or email address. Powdercrawl does not serve ads or set behavioural analytics cookies.'),
          ] },
          { heading: t('配信と記録', 'Delivery and logs'), paragraphs: [
            t('CloudflareがWebとMCPのリクエストを処理します。Powdercrawlは接続元IPアドレスを使ってリクエスト頻度を制限し、障害の調査や利用状況の把握のためにWorkersの実行ログを利用します。観測データベースには、利用者ごとの検索履歴を保存しません。', 'Cloudflare processes web and MCP requests. Powdercrawl uses the connecting IP address to rate-limit requests and uses Workers logs to investigate errors and monitor service usage. The observations database does not store a search history for individual users.'),
            t('Powdercrawlが気象庁から観測データを取得した際の処理記録は、データベースに7日間保持します。', 'Powdercrawl keeps database records of its own observation collection jobs from JMA for seven days.'),
          ] },
        ],
      }
    default:
      return null
  }
}
