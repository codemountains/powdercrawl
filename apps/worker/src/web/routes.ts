import {
  dailyHistoryLimitDays,
  maxResultLimit,
  nearbySnowPath,
  type SnowfallHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { forecastPath, type Locale, localPath, type Page, type PageContext, weatherMapPath } from './model';
import { rankingPage, regionPage, regionsPage } from './pages/area';
import { nearbySnowPage } from './pages/nearby-snow';
import {
  areaSlugSpelling,
  integerSpelling,
  jstHourSpelling,
  stationIdsSpelling,
  wholeNumberSpelling,
} from './pages/params';
import { mountainsPage, prefectureMountainsPage, skiResortsPage } from './pages/places';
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
  /** The page shows only catalogs that change with a deployment, so its cache key needs no D1 read. */
  catalogOnly?: true;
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
    catalogOnly: true,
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
  { name: '/regions', pattern: /^\/regions$/, page: regionsPage, cache: true, catalogOnly: true },
  {
    name: '/regions/:area',
    pattern: new RegExp('^\\/regions\\/(' + area + ')$'),
    page: (c, [, id]) => regionPage(c, id),
    cache: true,
  },
  { name: '/ski-resorts', pattern: /^\/ski-resorts$/, page: skiResortsPage, cache: true, catalogOnly: true },
  { name: '/mountains', pattern: /^\/mountains$/, page: mountainsPage, cache: true, catalogOnly: true },
  {
    name: '/mountains/:prefecture',
    pattern: new RegExp('^/mountains/(' + area + ')(?:/([a-z0-9-]+))?$'),
    page: (c, [, prefecture, band]) => prefectureMountainsPage(c, prefecture, band),
    cache: true,
    catalogOnly: true,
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
    name: nearbySnowPath,
    pattern: new RegExp('^' + nearbySnowPath + '$'),
    page: nearbySnowPage,
    queryDefinesView: true,
  },
  {
    name: '/observations/snowfall-totals',
    pattern: /^\/observations\/snowfall-totals$/,
    page: snowfallTotalsPage,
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

export async function dataPage(context: PageContext): Promise<Page | null> {
  const found = findRoute(context.path);
  return found ? found.route.page(context, found.match) : null;
}

export function markdownPath(path: string, lang: Locale) {
  return path === '/' ? localPath('/', lang).replace(/\/?$/, '/') + '.md' : localPath(path, lang) + '.md';
}

export function canonicalPageUrl(path: string, url: URL, lang: Locale) {
  const queryDefinesView = path === forecastPath || path === weatherMapPath || findRoute(path)?.route.queryDefinesView;
  return url.origin + localPath(path, lang) + (queryDefinesView ? url.search : '');
}
