import {
  dailyHistoryLimitDays,
  maxResultLimit,
  type SnowData,
  type SnowfallHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { type Locale, localPath, type Page, type PageContext } from './model';
import { rankingPage, regionPage, regionsPage } from './pages/area';
import { integerSpelling, wholeNumberSpelling } from './pages/params';
import { comparePage, nearbyPage, searchPage } from './pages/query';
import {
  stationDailyPage,
  stationDirectoryPage,
  stationHourlyPage,
  stationLatestPage,
  stationStatisticsPage,
} from './pages/station';
import { upperAirPage, upperAirStationPage } from './pages/upper-air';

/** The canonical spelling of a query value, or null when the edge cache does not store the page with it. */
type QueryValue = (value: string) => string | null;

/** A parameter whose value keeps the page out of the edge cache, as a search term does. */
const uncached: QueryValue = () => null;

interface Route {
  /** The path template that logs and traces record for the route's URLs, a bounded set of names. */
  name: string;
  pattern: RegExp;
  page: (context: PageContext, match: RegExpExecArray) => Promise<Page | null>;
  /**
   * The edge cache stores the page. Its URL keeps only the query parameters listed here, every one the
   * page reads (`true` for none). The app redirects other parameters, repeated ones and other spellings
   * of a value to that URL, so a query cannot bypass the cache.
   */
  cache?: true | Record<string, QueryValue>;
  /** The query selects what the page shows, so its canonical URL keeps the query. */
  queryDefinesView?: true;
}

const station = '\\/stations\\/(\\d{5})';
const area = '[a-z][a-z0-9-]*';
const snowfallRanking = '\\/rankings\\/snowfall\\/(' + snowfallHours.join('|') + ')h$';

/** Every data page. Guide pages and discovery files are served before these. */
const routes: Route[] = [
  { name: '/upper-air', pattern: /^\/upper-air$/, page: upperAirPage, cache: true },
  {
    name: '/upper-air/:wmoId',
    pattern: /^\/upper-air\/(\d{5})$/,
    page: (c, [, id]) => upperAirStationPage(c, id),
    cache: true,
  },
  {
    name: '/stations',
    pattern: /^\/stations$/,
    page: stationDirectoryPage,
    cache: { q: uncached, region: uncached, element: uncached },
  },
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
    cache: { hours: integerSpelling(historyLimitHours) },
  },
  {
    name: '/stations/:id/daily',
    pattern: new RegExp('^' + station + '\\/daily$'),
    page: (c, [, id]) => stationDailyPage(c, id),
    cache: { days: integerSpelling(dailyHistoryLimitDays) },
  },
  {
    name: '/stations/:id/statistics',
    pattern: new RegExp('^' + station + '\\/statistics$'),
    page: (c, [, id]) => stationStatisticsPage(c, id),
    cache: { hours: wholeNumberSpelling(historyLimitHours) },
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
    name: '/rankings/snowfall/:hours',
    pattern: new RegExp('^' + snowfallRanking),
    page: (c, [, hours]) => rankingPage(c, { hours: Number(hours) as SnowfallHours }),
    // The app redirects an area it resolves to the area's path, so a region left here is not found.
    cache: { limit: integerSpelling(maxResultLimit), region: uncached },
  },
  {
    name: '/regions/:area/rankings/snowfall/:hours',
    pattern: new RegExp('^\\/regions\\/(' + area + ')' + snowfallRanking),
    page: (c, [, region, hours]) => rankingPage(c, { region, hours: Number(hours) as SnowfallHours }),
    cache: { limit: integerSpelling(maxResultLimit) },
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
  return findRoute(path)?.route.name ?? null;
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
