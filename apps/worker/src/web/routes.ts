import {
  dailyHistoryDayChoices,
  historyHourChoices,
  resultLimitChoices,
  type SnowData,
  type SnowfallHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { type Locale, localPath, type Page, type PageContext } from './model';
import { rankingPage, regionPage, regionsPage } from './pages/area';
import { comparePage, nearbyPage, searchPage } from './pages/query';
import {
  stationDailyPage,
  stationDirectoryPage,
  stationHourlyPage,
  stationLatestPage,
  stationStatisticsPage,
} from './pages/station';

interface Route {
  /** The path template that logs and traces record for the route's URLs, a bounded set of names. */
  name: string | ((match: RegExpExecArray) => string);
  pattern: RegExp;
  page: (context: PageContext, match: RegExpExecArray) => Promise<Page | null>;
  /**
   * The edge cache stores the page without a query. With `param`, it also stores
   * a query that selects one of the choices that page controls link to.
   */
  cache?: true | { param: string; choices: number[] };
  /** The query selects what the page shows, so its canonical URL keeps the query. */
  queryDefinesView?: true;
}

const station = '\\/stations\\/(\\d{5})';
const area = '[a-z][a-z0-9-]*';

/** Every data page. Guide pages and discovery files are served before these. */
const routes: Route[] = [
  { name: '/stations', pattern: /^\/stations$/, page: stationDirectoryPage, cache: true },
  {
    name: '/stations/:id',
    pattern: new RegExp('^' + station + '$'),
    page: (c, [, id]) => stationLatestPage(c, id),
    cache: true,
  },
  {
    name: '/stations/:id/hourly',
    pattern: new RegExp('^' + station + '\\/hourly$'),
    page: (c, [, id]) => stationHourlyPage(c, id),
    cache: { param: 'hours', choices: historyHourChoices },
  },
  {
    name: '/stations/:id/daily',
    pattern: new RegExp('^' + station + '\\/daily$'),
    page: (c, [, id]) => stationDailyPage(c, id),
    cache: { param: 'days', choices: dailyHistoryDayChoices },
  },
  {
    name: '/stations/:id/statistics',
    pattern: new RegExp('^' + station + '\\/statistics$'),
    page: (c, [, id]) => stationStatisticsPage(c, id),
    cache: true,
    queryDefinesView: true,
  },
  { name: '/regions', pattern: /^\/regions$/, page: regionsPage, cache: true },
  {
    name: '/regions/:area',
    pattern: new RegExp('^\\/regions\\/(' + area + ')$'),
    page: (c, [, id]) => regionPage(c, id),
    cache: true,
  },
  { name: '/rankings', pattern: /^\/rankings$/, page: (c) => rankingPage(c, null), cache: true },
  {
    name: ([, region]) => (region ? '/regions/:area' : '') + '/rankings/snowfall/:hours',
    pattern: new RegExp(
      '^(?:\\/regions\\/(' + area + '))?\\/rankings\\/snowfall\\/(' + snowfallHours.join('|') + ')h$',
    ),
    page: (c, [, region, hours]) => rankingPage(c, { region, hours: Number(hours) as SnowfallHours }),
    cache: { param: 'limit', choices: resultLimitChoices },
  },
  { name: '/stations/nearby', pattern: /^\/stations\/nearby$/, page: nearbyPage, queryDefinesView: true },
  { name: '/stations/compare', pattern: /^\/stations\/compare$/, page: comparePage, queryDefinesView: true },
  { name: '/observations/search', pattern: /^\/observations\/search$/, page: searchPage, queryDefinesView: true },
];

export function findRoute(path: string) {
  for (const route of routes) {
    const match = route.pattern.exec(path);
    if (match) return { route, match };
  }
  return null;
}

/** The path template of the data page at a path without its language prefix. */
export function dataRouteName(path: string) {
  const found = findRoute(path);
  if (!found) return null;
  const { name } = found.route;
  return typeof name === 'string' ? name : name(found.match);
}

/** The data page at a path without its language prefix, or null when no page exists there. */
export async function dataPage(data: SnowData, path: string, url: URL, lang: Locale): Promise<Page | null> {
  const found = findRoute(path);
  return found ? found.route.page({ data, path, url, lang }, found.match) : null;
}

// The Markdown representation of a page; the home page has no last segment to extend.
export function markdownPath(path: string, lang: Locale) {
  return path === '/' ? localPath('/', lang).replace(/\/?$/, '/') + '.md' : localPath(path, lang) + '.md';
}

export function canonicalPageUrl(path: string, url: URL, lang: Locale) {
  const queryDefinesView = findRoute(path)?.route.queryDefinesView ?? false;
  return url.origin + localPath(path, lang) + (queryDefinesView ? url.search : '');
}
