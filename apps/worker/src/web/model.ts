import { type SnowData, snowfallHours } from '@powdercrawl/snow-data/query';

export type Locale = 'ja' | 'en';

/** Picks the Japanese or English text for the page language. */
export function translator(lang: Locale) {
  return (ja: string, en: string) => (lang === 'ja' ? ja : en);
}
export function snowfallRankingPath(hours: number, region?: string) {
  return (region ? '/regions/' + encodeURIComponent(region) : '') + '/rankings/snowfall/' + hours + 'h';
}

export const rankingPath = snowfallRankingPath(24);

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

// Each station has one page per view, in the order of its navigation tabs.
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
}

export function link(label: string, href: string): Link {
  return { label, href };
}

export function elementControls(path: string, query: URLSearchParams, lang: Locale): Link[] {
  const t = translator(lang);
  const elements = [
    ['', t('すべて', 'All')],
    ['snow_depth', t('積雪深・降雪量', 'Snow depth and snowfall')],
    ['precipitation', t('降水量', 'Precipitation')],
    ['temperature', t('気温', 'Temperature')],
    ['wind', t('風', 'Wind')],
  ];
  return elements.map(([value, label]) => {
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
}

export type Cell = string | Link | Quantity | Reading | StationCell | TimeCell | { kind: 'parts'; parts: Cell[] };

export type Table = {
  headers: string[];
  rowHeader?: number;
  visibleColumns?: number;
} & (
  | { presentation?: 'latest' | 'hourly' | 'daily'; rows: Cell[][] }
  | {
      presentation: 'ranking';
      periodHours: number;
      rows: Array<[rank: string, station: StationCell, snowfall: Reading, prefecture: Link, published: Cell]>;
    }
);

export interface Section {
  id?: string;
  heading?: string;
  headingLevel?: 2 | 3 | 4;
  paragraphs?: string[];
  links?: Link[];
  controls?: Link[];
  table?: Table;
}

/** A home section heading: an uppercase label above a headline whose last words are emphasized. */
export interface HomeSectionHeading {
  label: string;
  headline: readonly [opening: string, continuation: string, emphasis: string];
}

export interface HomeContent {
  titleLines: [string, string];
  descriptionLines: string[][];
  agentUrls: { chatgpt?: string; claude?: string; muse?: string };
  webMcpPrompt: string;
  gettingStarted: HomeSectionHeading & {
    instructionSteps: string[][];
    prompt: string;
  };
  stationSearch: HomeSectionHeading & {
    descriptionPhrases: string[];
    /** Station names the search field types out as examples while it is empty and unfocused. */
    queryExamples: string[];
  };
  chat: HomeSectionHeading & {
    descriptionPhrases: string[];
    caption: string;
    scenes: Array<{
      title: string;
      // A turn opens with the user's question, or with the scheduled task that made the AI speak first.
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

/** What a data page is built from: the request and the language-specific data source. */
export interface PageContext {
  data: SnowData;
  path: string;
  url: URL;
  lang: Locale;
}

// The line that closes a page: a short lead and the page's other representation.
export interface Closing {
  lead: string;
  link: Link;
}

export interface Page {
  title: string;
  description: string;
  sections: Section[];
  dataset?: Record<string, unknown>;
  dataView?: {
    facts?: Array<{ label: string; value: Cell }>;
    navigation?: Link[];
    schemaType?: 'Dataset' | 'CollectionPage';
  };
  home?: HomeContent;
}
