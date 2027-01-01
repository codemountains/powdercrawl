import { jma } from '@powdercrawl/snow-data/jma/source';
import { type Locale, link, localPath, type Page, type Section, translator } from '../model';

const license = 'https://github.com/codemountains/powdercrawl/blob/main/LICENSE';

export function termsPage(lang: Locale, avalanche = false): Page {
  const t = translator(lang);

  const sections: Section[] = [
    {
      id: 'scope',
      heading: t('利用規約が適用されるサービス', 'Services covered by these terms'),
      paragraphs: [
        t(
          'codemountains が運営する Powdercrawl（以下「本サービス」）は、日本各地の雪と気象の観測値や Open-Meteo の予報を無料・登録不要で調べられるサービスです。本規約は、Webサイト（HTML・Markdown）の閲覧とMCPツールによる照会に適用します。ChatGPTなどを通じて照会する場合、そのクライアントの利用には提供元の利用条件も適用されます。',
          'Powdercrawl is a free service operated by codemountains for looking up snow and weather observations and Open-Meteo forecasts across Japan. No registration is required. These terms cover the website (HTML and Markdown) and queries made with the MCP tools. If you connect through ChatGPT or another client, the provider’s terms also apply to your use of that client.',
        ),
      ],
      links: [link(t('プライバシーポリシー', 'Privacy Policy'), localPath('/privacy', lang))],
    },
    {
      id: 'sources',
      heading: t('観測データの出典と Powdercrawl の計算', 'Observation sources and Powdercrawl calculations'),
      paragraphs: [
        t(
          '気象庁のラジオゾンデ観測の電文は、世界気象機関（WMO）のWIS 2.0を通じてCoreデータとして配信されます。Powdercrawl は電文から指定気圧面の値を抽出し、単位を変換します。上空の相対湿度は気温と露点温度から計算します。引用時は観測機関、配信元、地点、基準時刻と気圧面をお示しください。',
          'Radiosonde observations from the Japan Meteorological Agency (JMA) reach Powdercrawl as Core data through the World Meteorological Organization’s WIS 2.0 network. Powdercrawl extracts standard pressure levels, converts units and calculates relative humidity from temperature and dew point. Please credit JMA and WIS 2.0 and include the station, reference time and pressure level.',
        ),
        t(
          '観測所の積雪深や過去24時間の降雪量には、気象庁が公表した観測値と集計値を使います。たとえば、ある観測所の積雪深が3日前から何cm変わったかを計算するのは Powdercrawl です。降雪量ランキングも、気象庁の公表値をもとに Powdercrawl が作成します。各指標のデータソース、計算方法、欠測時の扱いは「指標と品質」で確認できます。',
          'Station snow depth and 24-hour snowfall come from observations and totals published by JMA. Powdercrawl calculates, for example, how much the snow depth at a station has changed since three days earlier. It also ranks stations by snowfall using published JMA figures. The metrics and quality guide explains the source of each figure, how it is calculated and how missing observations are handled.',
        ),
      ],
      links: [
        link(t('気象庁「最新の気象データ」', 'JMA observation data'), jma),
        link(t('気象庁「アメダス」', 'JMA AMeDAS observations'), 'https://www.jma.go.jp/bosai/amedas/'),
        link(t('WMOのデータ利用方針', 'WMO Unified Data Policy'), 'https://public.wmo.int/wmo-unified-data-policy'),
        link(t('指標と品質', 'Metrics and quality'), localPath('/methodology', lang)),
      ],
    },
    {
      id: 'reuse',
      heading: t('数値の再利用と出典の示し方', 'Reusing figures and crediting sources'),
      paragraphs: [
        t(
          '降雪・風の地図は、気象庁「今後の雪」と Open-Meteo の格子データを Powdercrawl が地図用に加工し、地理院タイルに重ねています。再利用時は表示した各レイヤーの出典と加工内容を明記し、元のページにリンクしてください。',
          'Powdercrawl adapts JMA snowfall analysis and Open-Meteo grids for display over GSI terrain tiles. When reusing the map, credit the sources of the visible layers, link to the originals and describe the processing.',
        ),
        t(
          '衛星積雪域の再利用時は、NASA NSIDC DAAC の引用方針に従い、Riggs and Hall (2021)、VIIRS/JPSS1 CGF Snow Cover Daily L3 Global 375m SIN Grid, Version 2、日本域、対象日、取得日と DOI を示してください。地図の投影変換と積雪判定は Powdercrawl が行っています。',
          'When reusing satellite snow cover, follow the NASA NSIDC DAAC citation policy. Cite Riggs and Hall (2021), VIIRS/JPSS1 CGF Snow Cover Daily L3 Global 375m SIN Grid, Version 2, Japan subset, with product date, access date and DOI. Powdercrawl reprojects the map and classifies the pixels.',
        ),
        ...(avalanche
          ? [
              t(
                '日本雪崩ネットワーク（JAN）の雪崩危険度は閲覧専用です。第三者への再配布・転用、期限後の保存や再表示はできません。最新の情報は該当する地域の詳細リンクから確認してください。',
                'Japan Avalanche Network (JAN) ratings are for viewing only. Do not redistribute or repurpose them, or retain or display them after expiry. Open the regional bulletin link to check current conditions.',
              ),
            ]
          : []),
        t(
          '気象庁の観測値は著作権の対象ではなく、公共データ利用規約も適用されないため、商用を含め自由に利用できます。Powdercrawl が計算した積雪深の変化量や降雪量ランキングなどの数値も、商用を含め自由に利用できます。ただし、計算値を気象庁の公表値として示すことはできません。記事やAIの回答で観測値を紹介する際は、観測所名、観測時刻、単位を添えると読み手が数値を確かめられます。降雪量ランキングなら「気象庁の過去24時間降雪量をもとに Powdercrawl が集計」と記し、集計の基準時刻と参照したランキングページのURLを添える方法があります。',
          'Numerical observation data from JMA is not protected by copyright and is outside the scope of the Public Data License, so you may reuse it freely, including for commercial purposes. You may also freely reuse figures calculated by Powdercrawl, such as snow depth changes and snowfall rankings, including for commercial purposes, but you must not present them as figures published by JMA. In an article or an AI response, giving the station name, observation time and unit helps readers verify a figure. For example, credit a ranking as “Ranked by Powdercrawl using JMA’s 24-hour snowfall totals” and include the time the reporting period ended and the URL of the ranking.',
        ),
        t(
          '気象庁の解説文など著作権で保護される資料を使う場合は、気象庁の利用規約に従い、出典名と元のページのURLを示してください。編集・加工した場合は、その旨と加工者を明記し、気象庁が加工結果を公表したと誤解される表示は避けてください。',
          'When reusing copyrighted JMA material, such as explanatory text, follow the JMA terms and give the source name and the URL of the original page. If you edit or adapt the material, identify it as edited, name the person or organization responsible and avoid presenting the edited version as an official JMA publication.',
        ),
        t(
          '予報データの提供元は Open-Meteo（CC BY 4.0）です。Powdercrawl はモデルごとの予報値を補正・集計・統合せずに提供します。再利用するときは予報の近くに Open-Meteo を出典として明記し、提供元とライセンスへのリンクを添えてください。変更した場合はその旨を明示してください。',
          'Open-Meteo provides forecast data under CC BY 4.0. Powdercrawl passes on each model’s values without correction, aggregation or blending. When reusing forecasts, credit and link to Open-Meteo next to the data, link to the licence and identify any changes you make.',
        ),
        t(
          '気象業務法により、気象庁以外の者が気象などの予報を業務として（反復・継続して）行うには、気象庁長官の許可が必要です。また、気象庁以外の者は、政令で定める場合を除き、気象などの警報をしてはなりません。Powdercrawl のデータを使って予報や警報を発表する場合は、気象庁の案内を確認してください。',
          'Under Japan’s Meteorological Service Act, anyone other than JMA who issues weather forecasts on a regular or repeated basis, including on a website, needs a forecasting licence from the Director-General of JMA. Only JMA may issue weather warnings, except in cases specified by Cabinet Order. If you use Powdercrawl data to issue forecasts or warnings, check JMA’s guidance.',
        ),
      ],
      links: [
        link('NASA NSIDC DAAC · VJ110A1F Version 2', 'https://doi.org/10.5067/2YJ7GZPW2NNB'),
        link(t('NSIDC の引用方針', 'NSIDC citation policy'), 'https://nsidc.org/about/data-use-and-copyright'),
        link('Open-Meteo', 'https://open-meteo.com/'),
        link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
        link(t('Open-Meteo のライセンス（英語）', 'Open-Meteo licence'), 'https://open-meteo.com/en/licence'),
        link(
          t('気象庁ホームページの利用規約', 'JMA website terms of use'),
          t('https://www.jma.go.jp/jma/kishou/info/coment.html', 'https://www.jma.go.jp/jma/en/copyright.html'),
        ),
        link(
          t('公共データ利用規約（第1.0版）', 'Public Data License (Version 1.0)'),
          t(
            'https://www.digital.go.jp/resources/open_data/public_data_license_v1.0',
            'https://www.digital.go.jp/en/resources/open_data/public_data_license_v1.0',
          ),
        ),
        link(
          t('気象庁「予報業務の許可について」', 'JMA: Forecasting Service Licensing'),
          t(
            'https://www.jma.go.jp/jma/kishou/minkan/kyoka.html',
            'https://www.jma.go.jp/jma/kishou/minkan/kyoka_en.html',
          ),
        ),
        link(
          t(
            '気象庁「気象業務法 第二十三条（警報の制限）」',
            'JMA: Meteorological Service Act, Article 23 (in Japanese)',
          ),
          'https://www.jma.go.jp/jma/kishou/info/ml-23.html',
        ),
      ],
    },
    {
      id: 'license',
      heading: t('ソースコードとページのライセンス', 'Licence for the source code and pages'),
      paragraphs: [
        t(
          'Powdercrawl のソースコードはApache License 2.0で公開しており、ページの文章やデザインもこのライセンスの条件で利用できます。Powdercrawl の名称とロゴはライセンスの対象外です。ただし、出典を示すために Powdercrawl の名称を使うことはできます。サイトで使用している他者のロゴ、フォント、ライブラリには、それぞれの権利者の条件が適用されます。',
          'Powdercrawl’s source code, including the text and design of its pages, is available under the Apache License 2.0. The Powdercrawl name and logo are not covered by the licence, but you may use the name to credit Powdercrawl as a source. Third-party logos, fonts and libraries used on the site are subject to their owners’ terms.',
        ),
      ],
      links: [link('Apache License 2.0', license)],
    },
    {
      id: 'safety',
      heading: t('観測値・予報の限界と現地での判断', 'Limits of observations and forecasts in the field'),
      paragraphs: [
        t(
          '観測値は各観測所の観測時刻の状況を示します。データには欠測、配信の遅れ、後日の訂正があり、運営者はその正確性、完全性、最新性を保証しません。観測所と山頂や滑走斜面では積もり方や雪質が異なります。Open-Meteo の予報と現地の気象が大きく異なる場合があります。Powdercrawl の提供範囲には、独自の予報、雪崩リスクの評価、滑走の安全性の判定、スキー場やリフトの営業案内は含まれません。',
          'Each reading describes conditions at the station at the observation time. Data can be missing, delayed or later corrected. The operator does not guarantee its accuracy, completeness or timeliness. Snow accumulation and quality can differ between a station, a summit and a slope. Open-Meteo forecasts can differ substantially from local conditions. Powdercrawl does not issue its own forecasts, assess avalanche risk or slope safety, or report whether a resort or lift is open.',
        ),
        t(
          'AIクライアントが提示する解釈や滑走先の提案は、そのクライアントが生成します。元の観測所名、時刻、品質表示を確かめてください。行き先や滑走の可否を決める際には、最新の予報・警報、現地の雪崩情報、施設の営業案内と実際の状況を確認してください。',
          'Your AI client generates its own interpretations and suggestions about where to ski or ride. Check the station, time and quality information for the original readings. Before choosing a destination or deciding whether to ski or ride, check current forecasts and warnings, local avalanche information, resort notices and conditions on site.',
        ),
      ],
    },
    {
      id: 'liability',
      heading: t('運営者の責任', 'Operator liability'),
      paragraphs: [
        t(
          '運営者の過失（重大な過失を除きます）によって利用者に損害が生じた場合、運営者の賠償責任は、直接かつ通常の損害に限ります。運営者に故意または重大な過失がある場合は、この制限を適用しません。また、この条項は、適用される法令上制限できない責任を制限するものではありません。',
          'If the operator’s negligence, other than gross negligence, causes you loss or damage, the operator is liable only for direct and ordinary damage. This limit does not apply if the operator acts intentionally or with gross negligence, and it does not limit any liability that cannot be limited under applicable law.',
        ),
      ],
    },
    {
      id: 'access',
      heading: t('禁止事項と利用制限', 'Prohibited use and rate limits'),
      paragraphs: [
        t(
          'AIクライアントやプログラムからも照会できます。ただし、他の利用者のアクセスを妨げるほど大量のリクエストを送ること、アクセス制限を回避すること、不正アクセスを試みること、運営者の許可なく脆弱性を探索すること、本サービスの運営を妨げること、Powdercrawl の計算値を気象庁の公表値として示すなど出典を誤認させる表示をすることは禁止します。',
          'AI clients and other programs may query the service. You must not send requests at a volume that disrupts access for other users, bypass access limits, attempt unauthorized access, probe for vulnerabilities without the operator’s permission, disrupt the service, or misrepresent sources, for example by presenting Powdercrawl calculations as figures published by JMA.',
        ),
        t(
          '過剰な負荷を防ぐため、運営者はリクエストの頻度を制限します。HTTP 429が返った場合は、応答のRetry-Afterヘッダーで指定された時間を待ってから再度照会してください。禁止事項に当たる利用を確認した場合、運営者は事前に通知することなく、そのアクセスを制限または遮断することがあります。脆弱性を見つけた場合は、お問い合わせ窓口へお知らせください。',
          'The operator limits request rates to prevent overload. If you receive HTTP 429, wait for the interval in the Retry-After response header before trying again. If the operator finds prohibited use, it may restrict or block that access without notice. If you find a vulnerability, please report it through the contact address.',
        ),
      ],
    },
    {
      id: 'changes',
      heading: t('本サービスの変更・中断と規約の改定', 'Service changes, interruptions and revisions to these terms'),
      paragraphs: [
        t(
          '保守、障害、配信元でのデータ提供の中断などにより、更新が遅れたり、観測値や予報の配信、MCPツールを一時停止したりする場合があります。運営者は、本サービスの内容を変更し、または提供を終了することがあります。本規約を改定する際は、変更内容と適用開始日を事前にこのページでお知らせします。',
          'Maintenance, outages or interruptions to upstream data feeds can delay updates or temporarily interrupt data delivery or access to the MCP tools. The operator may change the service or stop providing it. When the operator revises these terms, it will publish the changes and their effective date on this page in advance.',
        ),
        t(
          '予報の提供開始日から、Open-Meteo の予報の出典、再利用条件、利用上の注意を追加します。',
          'The forecast attribution, reuse conditions and limitations apply from the day Powdercrawl starts serving Open-Meteo forecasts.',
        ),
      ],
    },
    {
      id: 'governing-law',
      heading: t('準拠法、管轄裁判所、お問い合わせ', 'Governing law, jurisdiction and contact'),
      paragraphs: [
        t(
          '本規約は日本法に準拠し、日本語版を正本とします。英語版は参考訳で、内容に相違がある場合は日本語版が優先します。本規約または本サービスに関する紛争は、訴額に応じ、運営者の住所地を管轄する簡易裁判所または地方裁判所を第一審の専属的合意管轄裁判所とします。ただし、法令により別の裁判所に訴えを提起できる場合は、その定めによります。',
          'These terms are governed by the laws of Japan. The Japanese version is the official text. The English version is a translation for reference, and the Japanese version prevails if they differ. Depending on the amount in dispute, the summary court or district court with jurisdiction over the operator’s address has exclusive jurisdiction in the first instance over any dispute relating to these terms or the service, unless the law allows proceedings to be brought in another court.',
        ),
        t(
          '規約の内容に関するご質問やデータの誤りのご連絡は、お問い合わせ窓口へお寄せください。',
          'Please use the contact details below for questions about the terms or to report a possible error in the data.',
        ),
      ],
      links: [link(t('お問い合わせ窓口', 'Contact the operator'), localPath('/privacy#contact', lang))],
    },
  ];
  return {
    title: t('利用規約', 'Terms of Use'),
    description: t(
      'Powdercrawl のWebサイトとMCPツールの利用条件と、観測値や予報の再利用方法です。2026年12月1日制定。',
      'Conditions for using the Powdercrawl website and MCP tools, and how to reuse observations and forecasts. Adopted December 1, 2026.',
    ),
    sections,
  };
}
