import { maxNearbyRadiusKm, maxResultLimit, nearbySnowPath, snowfallHours } from '@powdercrawl/snow-data/query';
import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters';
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
import { findRoute } from '../routes';
import { agentSkillPath } from './guide';

export const errorStatuses = {
  400: 'Bad Request',
  404: 'Not Found',
  406: 'Not Acceptable',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
} as const;
export type ErrorStatus = keyof typeof errorStatuses;

export interface ErrorContext {
  status: ErrorStatus;
  path: string;
  url: URL;
  lang: Locale;
  detail?: string;
  retryAfterSeconds?: number;
}

export function errorPage({ status, path, url, lang, detail, retryAfterSeconds }: ErrorContext): Page {
  const t = translator(lang);
  const l = (ja: string, en: string, target: string) => link(t(ja, en), localPath(target, lang));
  const stations = l('観測所一覧', 'Station directory', '/stations');
  const regions = l('地域を選ぶ', 'Browse regions', '/regions');
  const rankings = l('過去24時間の降雪量ランキング', '24-hour snowfall ranking', rankingPath);
  const home = l('ホーム', 'Home', '/');
  const mcpGuide = l('MCPの接続手順', 'MCP connection guide', '/docs/mcp');
  const usage = l('使い方', 'How to use Powdercrawl', '/docs');
  const statusLink = link(t('ステータス', 'Status'), statusPageUrl);
  const contact = l('お問い合わせ', 'Contact', '/privacy#contact');
  const route = findRoute(path)?.route;

  let title: string;
  let description: string;
  let next: Section;
  switch (status) {
    case 404:
      title = t('ページが見つかりません', 'Page not found');
      if (path.startsWith('/upper-air/')) {
        description = t(
          'この高層観測地点は見つかりません。全国の一覧で5桁のWMO地点番号を確認してください。',
          'Unknown upper-air station. Check the five-digit WMO station number in the national list.',
        );
        next = { links: [l('全国の高層観測', 'Upper-air stations in Japan', '/upper-air'), home] };
        break;
      }
      if (path.startsWith('/mountains/')) {
        description = t(
          'この都道府県の山一覧は見つかりません。都道府県を選び直してください。',
          'No list of mountains exists for this prefecture. Choose one from the list of prefectures.',
        );
        next = { links: [l('都道府県を選ぶ', 'Choose a prefecture', '/mountains'), home] };
        break;
      }
      description = route
        ? t(
            '指定した観測所番号または地域のページはありません。番号や地域名は観測所一覧と地域一覧で確認できます。',
            'No page exists for this station number or area. The station directory and the region list show the valid ones.',
          )
        : t(
            'このURLのページはありません。観測所・地域・降雪量ランキングのページから探せます。',
            'No page exists at this URL. Station, region and snowfall ranking pages are listed below.',
          );
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            '観測所のURLは /stations/ に続けて気象庁のアメダス地点番号（5桁）を付けた形です。観測所一覧では観測所名・番号・地域名・所在地で検索できます。',
            'A station URL is /stations/ followed by the five-digit JMA AMeDAS station number. Search the station directory by station name, number, region or Japanese address.',
          ),
        ],
        links: [stations, regions, rankings, home],
      };
      break;
    case 400: {
      title = t('検索条件を確認してください', 'Invalid query');
      if (path === nearbySnowPath) {
        description = t(
          `山名・スキー場名（${maxStationQueryLength}文字以内）か、検索候補の地点IDを1つ指定してください。上部・山麓はスキー場でのみ選べます。`,
          `Enter a name (up to ${maxStationQueryLength} characters) or one place ID from the search results. Only ski resorts accept an upper slope or base as the origin.`,
        );
        next = {
          paragraphs: [
            t(
              `種別（kind）を指定する場合は mountain か ski_resort です。集計期間は${snowfallHours.join('・')}時間から選んでください。検索半径は0 kmより大きく${maxNearbyRadiusKm} km以内、表示件数は1〜${maxResultLimit}件です。`,
              `If you set kind, use mountain or ski_resort. Choose a snowfall period in hours (${snowfallHours.join(', ')}), a radius greater than zero up to ${maxNearbyRadiusKm} km and a station limit from 1 to ${maxResultLimit}.`,
            ),
          ],
          links: [l('山・スキー場を再検索', 'Search mountains and ski resorts', path), mcpGuide, stations],
        };
        break;
      }
      description = t(
        'URLの検索条件に、このページが受け付けない値があります。地域名、観測所番号、対象期間、検索条件の範囲をご確認ください。',
        'The URL has a query value this page does not accept. Check the area, station numbers, time window and filter bounds.',
      );
      const withoutQuery =
        route && !route.queryDefinesView ? [l('条件を外したページ', 'This page without the query', path)] : [];
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            'クエリの値は数字だけで書き、上限を超えないようにしてください。観測所番号は5桁、期間は時間単位です。',
            'Write query values in digits only and within their limits. Station numbers have five digits and periods are in hours.',
          ),
          t(
            'MCP ツールでも同じ条件で照会できます。各ツールの引数と範囲は MCP の接続手順に載っています。',
            'The MCP tools answer the same queries. The MCP connection guide lists each tool’s arguments and ranges.',
          ),
        ],
        links: [...withoutQuery, mcpGuide, stations],
      };
      break;
    }
    case 429: {
      const seconds = retryAfterSeconds ?? 60;
      title = t('アクセスが集中しています', 'Too many requests');
      description = t(
        'このネットワークからのリクエストが上限に達しました。' + seconds + '秒後にもう一度お試しください。',
        'Requests from this network reached the limit. Try again in ' + seconds + ' seconds.',
      );
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            '上限はリクエスト数と、ページが読み取るデータ量の両方にかかり、' +
              seconds +
              '秒ごとに戻ります。応答の Retry-After ヘッダーが待つ秒数を示します。',
            'The limit counts both requests and the data that pages read, and it resets every ' +
              seconds +
              ' seconds. The Retry-After response header gives the seconds to wait.',
          ),
          t(
            'AI エージェントから続けて照会するときは、同じページを繰り返し読まず、一度の照会で必要な観測所や期間をまとめてください。',
            'When an AI agent queries repeatedly, have it combine the stations and periods it needs into fewer queries instead of reading the same page again.',
          ),
        ],
        links: [statusLink, usage],
      };
      break;
    }
    case 406:
      title = t('この形式では返せません', 'Format not available');
      description = t(
        'このページは HTML と Markdown で提供しています。Accept ヘッダーに text/html か text/markdown を含めてください。',
        'This page is served as HTML and Markdown. Include text/html or text/markdown in the Accept header.',
      );
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            'URLの末尾に .md を付けると、Accept ヘッダーにかかわらず Markdown 版を返します。構造化データが必要なときは MCP ツールを使ってください。',
            'Add .md to the end of the URL for the Markdown version whatever the Accept header says. For structured data, use the MCP tools.',
          ),
        ],
        links: [mcpGuide, usage],
      };
      break;
    case 503: {
      const seconds = retryAfterSeconds ?? 30;
      title = t('一時的に応答できません', 'Temporarily unavailable');
      description = t(
        'データベースとの通信が一時的に途切れ、このページを作れませんでした。' +
          seconds +
          '秒後にもう一度お試しください。',
        'The connection to the database dropped for a moment, so this page could not be built. Try again in ' +
          seconds +
          ' seconds.',
      );
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            '多くは同じURLを読み直すだけで表示できます。応答の Retry-After ヘッダーが待つ秒数を示します。続くときはステータスページで稼働状況を確認してください。',
            'Reading the same URL again usually works. The Retry-After response header gives the seconds to wait. If it continues, check the status page for service availability.',
          ),
        ],
        links: [statusLink, home],
      };
      break;
    }
    case 500:
      title = t('ページを表示できませんでした', 'Something went wrong');
      description = t(
        'サーバーで問題が起き、このページを作れませんでした。しばらくしてからもう一度お試しください。',
        'The server ran into a problem and could not build this page. Try again in a little while.',
      );
      next = {
        heading: t('次に試すこと', 'What to try next'),
        paragraphs: [
          t(
            '問題は記録され、修正の対象になります。続くときはステータスページで稼働状況を確認するか、お問い合わせください。',
            'The problem was recorded for a fix. If it continues, check the status page for service availability or contact us.',
          ),
        ],
        links: [statusLink, contact, home],
      };
      break;
  }

  const agentPrompt =
    t('次の手順書を読み、記載の手順に従ってください。', 'Read the guide below and follow its instructions.') +
    '\n' +
    url.origin +
    agentSkillPath;
  const agents: Section = {
    heading: t('AI エージェントで調べる', 'Ask your AI agent'),
    paragraphs: [
      t(
        'Powdercrawl の観測データは、AI エージェントから MCP サーバー（' +
          url.origin +
          '/mcp）で照会できます。登録は要りません。次のプロンプトを AI エージェントに貼り付けると、接続手順書を読んで設定します。',
        'AI agents can query Powdercrawl observations through the MCP server at ' +
          url.origin +
          '/mcp, with no sign-up. Paste the prompt below into your AI agent, and it reads the setup guide and connects.',
      ),
    ],
    prompt: agentPrompt,
    links: [mcpGuide, link('llms.txt', '/llms.txt')],
  };

  const requested = url.pathname + url.search;
  return {
    title,
    description,
    status,
    dataView: {
      facts: [
        { label: t('HTTP ステータス', 'HTTP status'), value: status + ' ' + errorStatuses[status] },
        { label: t('リクエストした URL', 'Requested URL'), value: requested },
        ...(detail ? [{ label: t('詳細', 'Detail'), value: detail }] : []),
        ...(retryAfterSeconds !== undefined
          ? [{ label: 'Retry-After', value: t(retryAfterSeconds + ' 秒', retryAfterSeconds + ' seconds') }]
          : []),
      ],
    },
    sections: [next, agents],
  };
}
