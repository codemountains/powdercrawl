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
import {
  areaSlugSpelling,
  integerSpelling,
  jstHourSpelling,
  stationIdsSpelling,
  wholeNumberSpelling,
} from './pages/params';
import { comparePage, nearbyPage, searchPage, snowfallTotalsPage } from './pages/query';
import {
  stationDailyPage,
  stationDirectoryPage,
  stationHourlyPage,
  stationLatestPage,
  stationStatisticsPage,
} from './pages/station';
import { upperAirPage, upperAirStationPage } from './pages/upper-air';

type QueryValue = (value: string) => string | null;

const uncached: QueryValue = () => null;

interface Route {
  name: string;
  pattern: RegExp;
  page: (context: PageContext, match: RegExpExecArray) => Promise<Page | null>;
  cache?: true | Record<string, QueryValue>;
  queryDefinesView?: true;
}

const station = '\\/stations\\/(\\d{5})';
const area = '[a-z][a-z0-9-]*';
const snowfallRanking = '\\/rankings\\/snowfall\\/(' + snowfallHours.join('|') + ')h$';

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
    // The citation URL of a fixed period has from_jst and to_jst in this order.
    cache: { hours: integerSpelling(historyLimitHours), from_jst: jstHourSpelling, to_jst: jstHourSpelling },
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
  {
    name: '/observations/snowfall-totals',
    pattern: /^\/observations\/snowfall-totals$/,
    page: snowfallTotalsPage,
    // Same order as the citation URL, which then needs no redirect.
    cache: {
      from_jst: jstHourSpelling,
      to_jst: jstHourSpelling,
      station_ids: stationIdsSpelling,
      region: areaSlugSpelling,
      limit: integerSpelling(maxResultLimit),
    },
    queryDefinesView: true,
  },
];

export function findRoute(path: string) {
  for (const route of routes) {
    const match = route.pattern.exec(path);
    if (match) return { route, match };
  }
  return null;
}

export function dataRouteName(path: string) {
  return findRoute(path)?.route.name ?? null;
}

export async function dataPage(data: SnowData, path: string, url: URL, lang: Locale): Promise<Page | null> {
  const found = findRoute(path);
  return found ? found.route.page({ data, path, url, lang }, found.match) : null;
}

export function markdownPath(path: string, lang: Locale) {
  return path === '/' ? localPath('/', lang).replace(/\/?$/, '/') + '.md' : localPath(path, lang) + '.md';
}

export function canonicalPageUrl(path: string, url: URL, lang: Locale) {
  const queryDefinesView = findRoute(path)?.route.queryDefinesView ?? false;
  return url.origin + localPath(path, lang) + (queryDefinesView ? url.search : '');
}
