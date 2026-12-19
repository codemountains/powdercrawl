import type { Metric, PrecipitationMetric, Station } from '@powdercrawl/snow-data/query';
import { areaByName } from '@powdercrawl/snow-data/stations/regions';
import {
  type Locale,
  link,
  localPath,
  type Quantity,
  type Reading,
  type StationCell,
  type TimeCell,
  translator,
} from './model';

const unavailableLabels = {
  missing: ['欠測', 'Missing'],
  out_of_season: ['季節休止', 'Out of season'],
  not_observed: ['観測なし', 'Not observed'],
} satisfies Record<string, [string, string]>;

export const qualityLabels: Record<number, [string, string]> = {
  8: ['正常値', 'normal'],
  5: ['準正常値・注意', 'quasi-normal, caution'],
  4: ['資料不足値', 'insufficient data'],
  3: ['疑問値', 'questionable'],
  2: ['利用不適値', 'unsuitable'],
  1: ['資料なし', 'unreported'],
  0: ['統計しない', 'not calculated'],
};
export const amedasQualityLabels: Record<number, [string, string]> = {
  0: ['正常値', 'normal'],
  1: ['準正常値・注意', 'quasi-normal, caution'],
  2: ['品質上の理由で非表示', 'withheld for quality'],
  3: ['品質上の理由で非表示', 'withheld for quality'],
  4: ['資料不足値', 'insufficient data'],
  5: ['休止中', 'suspended'],
  6: ['欠測', 'missing'],
};

export function jstTime(iso: string) {
  return iso.length === 10
    ? iso
    : new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function calendarDate(day: string, lang: Locale, includeYear = true) {
  const [year, month, date] = day.slice(0, 10).split('-').map(Number);
  return lang === 'ja'
    ? (includeYear ? year + '年' : '') + month + '月' + date + '日'
    : months[month - 1] + ' ' + date + (includeYear ? ', ' + year : '');
}

export function schema(
  variables: string[],
  place: Station | string,
  coverage?: string | null,
  precipitation: string[] = [],
  additional: { '@type': string; name: string; unitText?: string }[] = [],
) {
  return {
    variableMeasured: [
      ...variables.map((name) => ({ '@type': 'PropertyValue', name, unitText: 'cm' })),
      ...precipitation.map((name) => ({ '@type': 'PropertyValue', name, unitText: 'mm' })),
      ...additional,
    ],
    spatialCoverage:
      typeof place === 'string'
        ? { '@type': 'Place', name: place }
        : {
            '@type': 'Place',
            name: place.name,
            alternateName: place.nameEn || undefined,
            identifier: place.id,
            address: place.address,
            geo: {
              '@type': 'GeoCoordinates',
              latitude: place.latitude,
              longitude: place.longitude,
              elevation: place.elevation,
            },
          },
    ...(coverage && { temporalCoverage: coverage }),
  };
}

export function coverage(from: string | null, to: string | null) {
  if (!from || !to) return null;
  return from === to ? from : from + '/' + to;
}

export type DisplayMetric = Metric | PrecipitationMetric;
export type MetricKind = 'snowDepth' | 'snowfall' | 'precipitation';

export function dataLabels(lang: Locale) {
  const t = translator(lang);
  return {
    station: t('観測所（番号）', 'Station (number)'),
    prefecture: t('都道府県', 'Prefecture'),
    elevation: t('標高', 'Elevation'),
    area: t('対象地域', 'Area'),
    snowDepth: t('積雪深', 'Snow depth'),
    metric: t('指標', 'Metric'),
    value: t('値', 'Value'),
    period: t('集計期間', 'Period'),
    observed: t('観測時刻', 'Observed'),
    published: t('公開時刻', 'Published'),
    quality: t('品質', 'Quality'),
    source: t('データソース', 'Source'),
    stationDirectory: t('気象庁の観測所一覧', 'JMA station directory'),
  };
}

/** The counts that every snowfall ranking reports, with its rows' ranks. */
interface RankingCounts {
  total: number;
  eligible: number;
  excluded: number;
  omittedTiedStations: number;
  rows: readonly { rank: number | null }[];
}

export function dataFormat(lang: Locale) {
  const t = translator(lang);
  const tr = (labels: [string, string]) => t(...labels);
  const href = (target: string) => localPath(target, lang);
  const name = (station: Station) => (lang === 'en' && station.nameEn ? station.nameEn : station.name);
  const stationTitleName = (s: Station) => t(`${name(s)}（${s.prefecture}）`, `${name(s)}, ${s.prefecture}`);
  const stationLocation = (s: Station) =>
    t(
      `${name(s)}の観測所（${s.prefecture}、標高${s.elevation} m）`,
      `the ${name(s)} station (${s.prefecture}, elevation ${s.elevation} m)`,
    );
  const stationCell = (s: Station): StationCell => ({ kind: 'station', name: name(s), number: s.id, url: s.url });
  const prefectureLink = (s: Station) =>
    link(areaByName(s.prefectureId)?.[lang] ?? s.prefecture, href('/regions/' + s.prefectureId));
  const timeLabel = (iso: string) => {
    if (iso.length === 10) return calendarDate(iso, lang);
    const jst = jstTime(iso);
    return calendarDate(jst, lang) + ' ' + jst.slice(11, 16) + ' JST';
  };
  const timestamp = (iso: string | null): TimeCell | string =>
    iso ? { kind: 'time', iso, label: timeLabel(iso) } : '—';
  const reportingDate = (day: string, through = false): TimeCell => ({
    kind: 'time',
    iso: day,
    label: calendarDate(day, lang) + t(through ? 'まで' : '分', ''),
  });
  const value = (m: DisplayMetric, kind: MetricKind): Quantity | string => {
    if (m.state === 'no_phenomenon') {
      return t('積雪なし', kind === 'snowDepth' ? 'No snow on the ground' : 'No snow phenomenon');
    }
    if (m.state !== 'observed') return tr(unavailableLabels[m.state]);
    return m.value === null ? tr(unavailableLabels.missing) : { kind: 'quantity', value: m.value, unit: m.unit };
  };
  const isAmedas = (m: DisplayMetric) => 'qualitySystem' in m && m.qualitySystem === 'amedas_aqc';
  const isNormalQuality = (m: DisplayMetric) => m.quality === (isAmedas(m) ? 0 : 8);
  const qualityMeaning = (m: DisplayMetric) =>
    m.quality === null ? undefined : (isAmedas(m) ? amedasQualityLabels : qualityLabels)[m.quality];
  const quality = (m: DisplayMetric) => {
    if (m.quality === null) return '—';
    const label = m.state === 'not_observed' ? undefined : qualityMeaning(m);
    return (isAmedas(m) ? 'AQC ' : '') + m.quality + (label ? ' (' + tr(label) + ')' : '');
  };
  const metricSource = (m: DisplayMetric) =>
    isAmedas(m) ? t('気象庁 アメダス', 'JMA AMeDAS') : t('気象庁 最新データCSV', 'JMA latest data CSV');
  const metric = (m: DisplayMetric, kind: MetricKind, notes: 'compact' | 'visible' = 'compact'): Reading => ({
    kind: 'reading',
    value: value(m, kind),
    quality: m.quality === null ? undefined : quality(m),
    source: m.sourceUrl ? link(metricSource(m), m.sourceUrl) : undefined,
    collapseNotes: notes === 'compact' && m.state === 'observed' && m.value !== null && isNormalQuality(m),
  });
  const annotatedMetric = (m: DisplayMetric, kind: MetricKind): Reading => {
    const reading = metric(m, kind, 'visible');
    if (m.value === null || m.quality === null || isNormalQuality(m)) return reading;
    const meaning = qualityMeaning(m);
    return { ...reading, notice: meaning ? tr(meaning) : quality(m) };
  };
  const observationElements = (s: Station) =>
    [
      ...(s.elements.includes('snow_depth') ? [t('積雪深・降雪量', 'Snow depth and snowfall')] : []),
      ...(s.elements.includes('precipitation') ? [t('降水量', 'Precipitation')] : []),
      ...(s.elements.includes('temperature') ? [t('気温', 'Temperature')] : []),
      ...(s.elements.includes('wind') ? [t('風', 'Wind')] : []),
    ].join(t('、', ', '));
  const periodPrecipitation = (hours: number) => t(hours + '時間降水量', hours + '-hour precipitation');
  /** How many stations a ranking considered, ranked and excluded, and how many past its limit tie with the last row. */
  const rankingCounts = ({ total, eligible, excluded, omittedTiedStations: omitted, rows }: RankingCounts) => {
    const counts = t(
      '対象 ' + total + '地点、採用 ' + eligible + '地点、除外 ' + excluded + '地点。',
      total + ' stations considered, ' + eligible + ' eligible, ' + excluded + ' excluded.',
    );
    const rank = rows.at(-1)?.rank;
    if (!omitted || !rank) return counts;
    return (
      counts +
      t(
        rank + '位と同順位の地点がほかに' + omitted + '地点ありますが、表示件数の上限により省略しています。',
        ' ' +
          omitted +
          (omitted === 1 ? ' more station shares rank ' : ' more stations share rank ') +
          rank +
          (omitted === 1 ? ' but is' : ' but are') +
          ' not shown because of the limit.',
      )
    );
  };
  const labels = dataLabels(lang);
  return {
    t,
    tr,
    labels,
    href,
    name,
    stationTitleName,
    stationLocation,
    observationElements,
    periodPrecipitation,
    rankingCounts,
    stationCell,
    prefectureLink,
    timeLabel,
    timestamp,
    reportingDate,
    value,
    quality,
    isNormalQuality,
    metricSource,
    metric,
    annotatedMetric,
  };
}
