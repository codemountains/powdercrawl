import { type Place, type PlaceKind, type SnowData, snowfallHours } from '@powdercrawl/snow-data/query';
import { type ForecastInput, pressureTemperatures } from '../forecast/provider.ts';

export type Locale = 'ja' | 'en';

export function translator(lang: Locale) {
  return (ja: string, en: string) => (lang === 'ja' ? ja : en);
}
export function snowfallRankingPath(hours: number, region?: string) {
  return (region ? '/regions/' + encodeURIComponent(region) : '') + '/rankings/snowfall/' + hours + 'h';
}

export const rankingPath = snowfallRankingPath(24);
export const snowfallTotalsPath = '/observations/snowfall-totals';

export function snowfallTotalsUrl(region?: string) {
  return snowfallTotalsPath + (region ? '?region=' + encodeURIComponent(region) : '');
}

export function matchSnowfallRanking(path: string) {
  const match = /^(?:\/regions\/([a-z][a-z0-9-]*))?\/rankings\/snowfall\/([1-9]\d?)h$/.exec(path);
  if (!match) return null;
  const hours = snowfallHours.find((period) => period === Number(match[2]));
  return hours ? { region: match[1], hours } : null;
}

export const rankingOverviewLimit = 10;
export const statusPageUrl = 'https://status.powdercrawl.com/';

export function localPath(path: string, lang: Locale) {
  return lang === 'ja' ? path : path === '/' ? '/en' : '/en' + path;
}

export const forecastPath = '/forecast';
export const snowCoverPath = '/snow-cover';
export const snowCoverApi = '/api/snow-cover';
export const weatherMapPath = '/forecast/map';
export const weatherMapApi = '/api/weather-map';
export const forecastLicenseUrl = 'https://creativecommons.org/licenses/by/4.0/';

type ForecastPoint = Pick<ForecastInput, 'latitude' | 'longitude' | 'elevation'> | Place;

export function forecastPointLinks(origin: string, lang: Locale, input: ForecastPoint): Link[] {
  const t = translator(lang);
  const point = forecastPointUrl(origin, lang, input);
  const aloft = new URL(point);
  aloft.searchParams.set('hourly', pressureTemperatures.join(','));
  return [
    {
      label: t('周辺のモデル別予報を見る（Open-Meteo）', 'View nearby forecasts by model (Open-Meteo)'),
      href: point.href,
      nofollow: true,
    },
    {
      label: t('上空の気温予報（850・700・500 hPa）', 'Temperature forecasts at 850, 700 and 500 hPa'),
      href: aloft.href,
      nofollow: true,
    },
  ];
}

export function forecastPointUrl(origin: string, lang: Locale, input: ForecastPoint) {
  const url = new URL(localPath(forecastPath, lang), origin);
  if ('point' in input) {
    url.searchParams.set('place_id', input.id);
    if (input.kind === 'ski_resort') url.searchParams.set('point', input.point);
    return url;
  }
  url.searchParams.set('latitude', String(input.latitude));
  url.searchParams.set('longitude', String(input.longitude));
  if (input.elevation !== undefined) url.searchParams.set('elevation', String(input.elevation));
  return url;
}

export function forecastUrl(origin: string, lang: Locale, input: ForecastInput, place?: Place) {
  const url = forecastPointUrl(origin, lang, place ?? input);
  url.searchParams.set('forecast_days', String(input.forecast_days));
  url.searchParams.set('models', input.models.join(','));
  url.searchParams.set('hourly', input.hourly.join(','));
  return url.href;
}

export const stationViews = ['', '/hourly', '/daily', '/statistics'] as const;
export function viewsForStation(elements: string[]) {
  const snow = elements.includes('snow_depth');
  return stationViews.filter((view) => {
    if (view === '/statistics') return snow;
    if (view === '/daily') return snow || elements.includes('precipitation');
    return true;
  });
}
export type StationView = (typeof stationViews)[number];

export function stationPath(id: string, view: StationView = '') {
  return '/stations/' + id + view;
}

export function regionRanking(id: string) {
  return snowfallRankingPath(24, id);
}

export interface Link {
  label: string;
  href: string;
  current?: boolean;
  nofollow?: true;
  markdownHref?: string;
}

export function link(label: string, href: string): Link {
  return { label, href };
}

export function clientUrl(url: string | undefined) {
  const href = url?.trim();
  return href && /^https:\/\//i.test(href) && URL.canParse(href) ? href : undefined;
}

export type AgentUrls = { chatgpt?: string; claude?: string; muse?: string };

export interface AgentClient {
  name: string;
  asset: string;
  logoLabel?: string;
  size: number;
}

export interface ClientCard extends AgentClient {
  href: string;
  title: string;
  description: string;
  action: string;
}

export const agentClients: Record<keyof AgentUrls, AgentClient> = {
  chatgpt: { name: 'ChatGPT', asset: 'openai', logoLabel: 'OpenAI', size: 40 },
  claude: { name: 'Claude', asset: 'claude', size: 20 },
  muse: { name: 'Muse', asset: 'muse', size: 20 },
};

export function linkedAgentClients(urls: AgentUrls) {
  return (Object.keys(agentClients) as Array<keyof AgentUrls>).flatMap((key) => {
    const href = clientUrl(urls[key]);
    return href ? [{ key, ...agentClients[key], href }] : [];
  });
}

export function stationElements(lang: Locale) {
  const t = translator(lang);
  return [
    { id: 'snow_depth', label: t('積雪深・降雪量', 'Snow depth and snowfall'), short: t('雪', 'Snow') },
    { id: 'precipitation', label: t('降水量', 'Precipitation'), short: t('降水', 'Precip') },
    { id: 'temperature', label: t('気温', 'Temperature'), short: t('気温', 'Temp') },
    { id: 'wind', label: t('風', 'Wind'), short: t('風', 'Wind') },
  ];
}

export function elementControls(path: string, query: URLSearchParams, lang: Locale): Link[] {
  const elements = [{ id: '', label: translator(lang)('すべて', 'All') }, ...stationElements(lang)];
  return elements.map(({ id: value, label }) => {
    const search = new URLSearchParams(query);
    if (value) search.set('element', value);
    else search.delete('element');
    return {
      ...link(label, path + (search.size ? '?' + search : '')),
      current: value === (query.get('element') ?? ''),
    };
  });
}

export interface StationCell {
  kind: 'station';
  name: string;
  number: string;
  url: string;
}

export function stationLink(station: StationCell): Link {
  return link(station.name + ' (' + station.number + ')', station.url);
}

export interface Quantity {
  kind: 'quantity';
  value: number;
  unit: 'cm' | 'mm' | '°C' | 'm/s' | '%' | 'h' | 'm';
}

export interface Reading {
  kind: 'reading';
  value: string | Quantity;
  quality?: string;
  source?: Link;
  collapseNotes?: boolean;
  notice?: string;
}

export interface TimeCell {
  kind: 'time';
  iso: string;
  label: string;
  shortLabel?: string;
}

export interface AnnotatedCell {
  kind: 'annotated';
  value: Cell;
  note: Cell;
}

export type Cell =
  | string
  | Link
  | Quantity
  | Reading
  | StationCell
  | TimeCell
  | AnnotatedCell
  | { kind: 'parts'; parts: Cell[] };

export type Table = {
  headers: string[];
  rowHeader?: number;
  visibleColumns?: number;
} & (
  | { presentation?: 'latest' | 'hourly' | 'daily' | 'pressure'; rows: Cell[][] }
  | {
      presentation: 'ranking';
      periodHours: number;
      rows: Array<[rank: string, station: StationCell, snowfall: Reading, prefecture: Link, published: Cell]>;
    }
);

/** What a search box looks for. A `place` is a mountain or a ski resort. */
export type SearchTarget = 'station' | PlaceKind | 'place' | 'forecast';

export interface Section {
  id?: string;
  heading?: string;
  headingLevel?: 2 | 3 | 4;
  paragraphs?: string[];
  bullets?: string[];
  afterBullets?: string[];
  prompt?: string;
  clients?: ClientCard[];
  links?: Link[];
  controls?: Link[];
  /** A new search keeps the filters. */
  search?: { target: SearchTarget; query: string; filters?: Array<[name: string, value: string]> };
  nearbySnowForm?: { placeId: string; point?: 'upper' | 'base'; hours: number; radiusKm: number; limit: number };
  table?: Table;
  /**
   * What Markdown shows in place of `table` for a long list: an ID on each row, and no links.
   * A URL on every row would make the list too long for an AI client to read in one fetch.
   */
  markdownTable?: { legend?: string; headers: string[]; rows: string[][] };
}

export interface HomeSectionHeading {
  label: string;
  headline: readonly [opening: string, continuation: string, emphasis: string];
}

export interface HomeContent {
  titleLines: [string, string];
  descriptionLines: string[][];
  agentUrls: AgentUrls;
  gettingStarted: HomeSectionHeading & {
    instructionSteps: string[][];
    prompt: string;
    guide: Link;
  };
  stationSearch: HomeSectionHeading & {
    descriptionPhrases: string[];
    queryExamples: Record<'station' | PlaceKind, string[]>;
    avalanche?: Link;
  };
  chat: HomeSectionHeading & {
    descriptionPhrases: string[];
    scenes: Array<{
      title: string;
      turns: Array<
        ({ question: string } | { schedule: string }) & {
          answer: string;
          ranking?: Array<{ label: string; cm: number }>;
        }
      >;
      link: Link;
    }>;
  };
  faq: {
    heading: string;
    groups: Array<{
      title: string;
      items: Array<{ question: string; answer: string; link?: Link }>;
    }>;
  };
}

export interface PageContext {
  data: SnowData;
  path: string;
  url: URL;
  lang: Locale;
  forecastEnabled: boolean;
  avalancheAvailable?: (place: Place) => boolean;
}

export interface Closing {
  lead: string;
  link: Link;
}

export interface Page {
  title: string;
  snowCoverMap?: string;
  weatherMap?: string;
  description: string;
  lead?: string;
  sections: Section[];
  avalanche?: {
    html: string;
    css: string;
    preview?: { title: string; description: string; url: string };
  };
  status?: number;
  dataset?: Record<string, unknown>;
  datasetSource?: string;
  dataView?: {
    facts?: Array<{ label: string; value: Cell }>;
    /** Tells Markdown readers how an ID in a `markdownTable` becomes a URL: by adding it to `href`. */
    markdownList?: { label: string; href: string; id: 'station_id' | 'place_id'; filtered: boolean };
    navigation?: Link[];
    schemaType?: 'Dataset' | 'CollectionPage';
  };
  home?: HomeContent;
}
