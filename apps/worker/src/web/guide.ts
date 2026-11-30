import { jma } from '@powdercrawl/snow-data/jma/source'
import { link, localPath, rankingPath, type HomeContent, type Locale, type Page } from './model'

export const guidePaths = ['/', '/docs', '/docs/mcp', '/methodology', '/terms', '/privacy', '/rankings']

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
      const titleLines: [string, string] = lang === 'ja' ? ['次のパウダーデイを', '見つける。'] : ['Find your next ', 'powder day.']
      const examples = [l('白馬', 'Hakuba', '/stations/48141'), l('倶知安', 'Kutchan', '/stations/16217'), l('酸ケ湯', 'Sukayu', '/stations/31482')]
      const resources: HomeContent['resources'] = [
        { icon: 'stations', heading: t('地域から探す', 'Browse by region'), paragraphs: [t('行きたい地方や都道府県から、近くの積雪観測所を探せます。', 'Find snow stations near your destination, by region or prefecture.')], links: [regions, stations] },
        { icon: 'ranking', heading: t('降雪量を比べる', 'Compare snowfall'), paragraphs: [t('過去24時間の公式降雪量を、同じ観測時刻で比較できます。', 'Compare official 24-hour snowfall across stations at the same observation time.')], links: [rankings] },
        { icon: 'terminal', heading: t('AIから調べる', 'Explore with AI'), paragraphs: [t('お使いのAIから、MCPを通じて積雪深や降雪量とその出典を取得できます。', 'Connect your AI client via MCP to look up snow depth and snowfall with sources.')], links: [mcp] },
      ]
      return {
        home: { titleLines, examples, resources },
        title: titleLines.join(''),
        description: t('日本のどこに、どれだけ雪が降ったか。気象庁の観測所で積雪深と降雪量を調べられます。', 'Find where fresh snow has fallen across Japan. Explore hourly snow depth and snowfall from JMA stations.'),
        sections: [
          { heading: t('観測所の例', 'Example stations'), links: examples },
          ...resources,
        ],
      }
    }
    case '/rankings':
      return {
        title: t('降雪量ランキング', 'Snowfall rankings'),
        description: t('全国・地方・都道府県の観測所を、気象庁の公式24時間降雪量で比較します。', 'Compare official 24-hour snowfall from JMA stations across Japan, by region or by prefecture.'),
        sections: [{ links: [rankings, regions, methodology] }],
      }
    case '/docs':
      return {
        title: t('Powdercrawlの使い方', 'Using Powdercrawl'),
        description: t('行き先の近くにある観測所を探し、積雪の推移や周辺の降雪量を調べられます。', 'Find a station near your destination and check how snow depth and snowfall have changed.'),
        sections: [
          { heading: t('観測所から調べる', 'Start with a station'), paragraphs: [t('観測所名、番号、地方または都道府県で検索してください。地点ページでは最新の積雪深とその3日前・7日前からの変化、直近1時間と24時間の降雪量を確認できます。シーズン累積降雪量には気象庁の起算日と集計終了日を添えます。毎時履歴は最大14日、日別履歴は最大30日まで確認できます。', 'Search by station name, number, region or prefecture. Each station page shows the latest snow depth, how it has changed over 3 and 7 days, and snowfall over the preceding 1 and 24 hours. Season totals include JMA’s reporting dates. Browse up to 14 days of hourly readings or 30 days of daily maxima.')], links: [stations, regions] },
          { heading: t('降雪量を比べる', 'Compare snowfall'), paragraphs: [t('全国または地域のランキングから、同じ基準時刻の降雪量を比較できます。', 'Use national and regional rankings to compare snowfall at the same reference time.')], links: [rankings, methodology] },
          { heading: t('AIで読む', 'Read with AI'), paragraphs: [t('データページのURLに .md を付けるか、Accept: text/markdown を指定するとMarkdownで取得できます。引用には観測所名、観測時刻、単位、出典とページのURLを添えてください。', 'Append .md to a data page URL or send Accept: text/markdown. Cite the station, observation time, unit, source and page URL.')], links: [mcp] },
        ],
      }
    case '/docs/mcp':
      return {
        title: t('MCP接続手順', 'Connect via MCP'),
        description: t('Streamable HTTPに対応したAIクライアントから、登録不要で観測データを照会できます。', 'Connect a Streamable HTTP MCP client to query observations without an account.'),
        sections: [
          { heading: t('接続先', 'Connection'), paragraphs: [t('クライアントでリモートMCPサーバーを追加し、次のURLとStreamable HTTPを指定してください。認証方式は「なし」を選びます。', 'Add a remote MCP server in your client, enter the URL below, select the Streamable HTTP transport and choose no authentication.'), origin + '/mcp'] },
          { heading: t('読み取り専用ツール', 'Read-only tools'), table: {
            headers: ['Tool', t('用途', 'Use')],
            rows: [
              ['search_stations', t('名前・番号・地域から観測所を探す', 'Find stations by name, number or region')],
              ['get_latest_observations', t('積雪深と3日前・7日前からの変化、公式1時間・24時間降雪量、シーズン累積降雪量を確認する', 'Retrieve snow depth, its 3-day and 7-day changes, official 1-hour and 24-hour snowfall and the season total')],
              ['get_observation_history', t('各時刻の1時間降雪量を含む毎時値を取得する（既定72時間、最大336時間）。interval に daily を指定すると日別値を取得でき、days は既定7日・最大30日', 'Get hourly readings including 1-hour snowfall (default 72 hours, maximum 336), or set interval to daily for daily maxima (days defaults to 7, maximum 30)')],
              ['get_rankings', t('全国または地域で降雪量を比較する（既定20件、最大100件）', 'Rank snowfall nationally or regionally (default 20 results, maximum 100)')],
            ],
          } },
          { heading: t('質問の例', 'Example questions'), paragraphs: [t('白馬の直近3時間の降雪量を1時間ごとに教えて。', 'How much snow fell in each of the last three hours at Hakuba?'), t('白馬の積雪深は過去3日でどう変わった？', 'How has snow depth changed at Hakuba over the past three days?'), t('長野県の観測所で、過去24時間に最も雪が降ったのはどこ？', 'Which station in Nagano Prefecture recorded the most snowfall over the past 24 hours?')], links: [stations, rankings] },
        ],
      }
    case '/methodology':
      return {
        title: t('指標と品質', 'Metrics and quality'),
        description: t('積雪深・降雪量の定義、気象庁の品質コード、ランキングの採用条件を示します。', 'Definitions for snow depth, snowfall, JMA quality codes and ranking eligibility.'),
        sections: [
          { heading: t('積雪深と降雪量', 'Depth and snowfall'), paragraphs: [t('積雪深は観測時刻に地面を覆う雪の深さです。1時間降雪量と24時間降雪量は、それぞれ観測時刻までの1時間、24時間に降った雪の深さです。気象庁の値をcmで表示します。', 'Snow depth measures snow on the ground at the observation time. JMA’s 1-hour and 24-hour snowfall give the depth of snow that fell during each period ending at the observation time, in centimetres.'), t('時刻は日本標準時（JST、UTC+09:00）で表示します。観測時刻は測定の基準、取得時刻は取得した時点、公開時刻はPowdercrawlが配信可能にした時点です。', 'Times on these pages use Japan Standard Time (UTC+09:00). Observation time is the measurement reference. Fetch and publication times identify retrieval and availability in Powdercrawl.') ] },
          { heading: t('日別の最大値とシーズン累積', 'Daily maxima and season snowfall'), paragraphs: [
            t('日別履歴には、JSTの各暦日の日最深積雪と、01時から24時までの各時刻における24時間降雪量の最大値を掲載します。降雪量の集計区間には前日も含まれることがあります。シーズン累積は気象庁が起算日から集計終了日までに記録した降雪の合計です。', 'Daily history shows the maximum snow depth for each JST calendar day and the largest rolling 24-hour snowfall ending at an hour from 01:00 to 24:00. That snowfall window can extend into the previous day. The season total covers snowfall from the JMA start date through the stated end date.'),
            t('日単位の値は、基準日を通常、1日前を遅延、それ以前を期限切れと表示します。日別履歴は直近の完了日、シーズン累積は毎朝05:15に取得する前日分が基準です。', 'Daily values are fresh for the expected reporting date, delayed one day earlier, and stale before that. Daily history uses the most recently completed day. The expected season reporting date advances at 05:15 JST each morning.'),
          ] },
          { heading: t('積雪深の「現象なし」', 'Snow depth marked “No snow phenomenon”'), paragraphs: [
            t('気象台などで積雪が観測されなかった場合、気象庁は積雪深を「--」と記録します。一部の地点では、積雪が1 cm未満の場合にもこの記号を使います。Powdercrawlでは「現象なし」と表示し、数値として報告された0 cmや欠測と区別します。', 'At meteorological observatories, JMA may record “--” when no snow cover is observed. Some stations also use this symbol for snow cover under 1 cm. Powdercrawl displays this as “No snow phenomenon” and preserves numeric zero and missing readings separately.'),
          ], links: [link(t('気象庁「雪の状況」凡例', 'JMA snow observation legend'), jma + 'snc_rct/legend.html')] },
          { heading: t('3日前・7日前からの積雪深の変化', '3-day and 7-day snow depth changes'), paragraphs: [
            t('Powdercrawlは最新の基準時刻と、その72時間前・168時間前の積雪深を観測所ごとに比較します。終了時の値から開始時の値を引いてcmで示します。品質8・5の観測値を使用し、品質5には注意を添えます。', 'Powdercrawl compares snow depth at the latest reference time with snow depth exactly 72 or 168 hours earlier at the same station. The change is the ending depth minus the starting depth in centimetres. Readings with JMA quality code 8 or 5 qualify. Quality 5 carries a caution.'),
            t('保持期間内で開始時と終了時の一方が欠測で、もう一方に有効な観測値がある場合は、欠測側を0 cmと仮定した参考値を示します。「現象なし」、季節休止、観測対象外、品質不足の数値はこの仮定の対象外です。両時点とも欠測なら期間全体の変化量は算出不可です。', 'For periods within the retention window, if one endpoint is missing and the other has a valid reading, an estimate assumes 0 cm at the missing endpoint. The assumption excludes “No snow phenomenon”, seasonal suspensions, inapplicable measurements and numeric readings with insufficient quality. If both endpoints are missing, the change for the full period is unavailable.'),
            t('開始時または終了時が欠測でも、保持期間内の比較で有効な観測値が2時点以上あれば、最初と最後の実測値の差を「観測で確認できた変化」として示します。', 'When either endpoint is missing, two or more valid readings within the retained comparison period can still show the change between the first and last available observations.'),
          ] },
          { heading: t('1時間降雪量の品質', '1-hour snowfall quality'), paragraphs: [
            t('1時間降雪量にはアメダスの品質フラグ（AQC）が付きます。0は正常値、1は準正常値、4は資料不足値です。数時間分の合計を求めるときは、対象の全時間に品質0または1の数値があることを確認してください。', 'The AMeDAS quality flag (AQC) for 1-hour snowfall is 0 for normal, 1 for quasi-normal and 4 for insufficient data. Sum a period only when every hour has a numeric reading with flag 0 or 1.'),
          ], links: [amedas] },
          { heading: t('気象庁CSVの品質コード', 'JMA CSV quality codes'), table: { headers: [t('コード', 'Code'), t('意味', 'Meaning')], rows: [
            ['8', t('正常値', 'Normal')], ['5', t('準正常値。注記付きで順位に採用', 'Quasi-normal. Eligible with a caution')], ['4', t('資料不足値', 'Insufficient data')], ['3', t('疑問値', 'Questionable')], ['2', t('利用不適値', 'Unsuitable')], ['1', t('資料なし・未報告', 'Absent or unreported')], ['0', t('統計しない', 'Not calculated')],
          ] } },
          { heading: t('鮮度・欠測・順位', 'Freshness, gaps and ranking'), paragraphs: [t('毎時値は観測から90分以内を通常、90分超120分以内を遅延、120分超を期限切れとします。欠測・観測対象外・季節休止はそれぞれ区別します。0 cmは有効な観測値です。', 'An hourly reading is fresh through 90 minutes, delayed above 90 through 120 minutes and stale above 120 minutes. Missing observations, inapplicable measurements and seasonal suspensions are identified separately. An observed zero is a valid value.'), t('最新の同一基準時刻で有効な品質8・5の降雪量を比較し、同値は同順位とします。欠測、期限切れ、その他の品質は順位から除きます。', 'Rankings compare valid quality 8 and 5 snowfall totals at the latest common reference time. Equal totals share a rank. Missing, stale and other-quality values are excluded.'), t('毎時履歴は直近14日を保持し、欠測した時刻もそのまま表示します。', 'Hourly records cover the most recent 14 days. Gaps remain visible.')], links: [link(t('気象庁のCSV仕様', 'JMA CSV documentation'), jma + 'docs/csv_dl_readme.html')] },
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
        sections: [{ heading: t('リクエストと記録', 'Requests and records'), paragraphs: [t('Powdercrawlは氏名やメールアドレスを求めず、広告や個人向けの行動分析用Cookieを使用しません。検索欄やMCPの入力には観測所名や地域名を指定してください。', 'Powdercrawl does not request your name or email, serve advertising or set behavioural analytics cookies. Use station and region names in queries and MCP inputs.'), t('配信にはCloudflareを利用し、サービス運用のためリクエストを処理します。観測データの取得ログは7日間保持します。', 'Cloudflare processes requests to deliver the service. Logs of observation collection are retained for seven days.')] }],
      }
    default:
      return null
  }
}
