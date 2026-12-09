import type {
  DayExtremes,
  ExtremeReading,
  PresentWeatherReading,
  Station,
  WeatherBlock,
  WeatherReading,
} from '@powdercrawl/snow-data/query';
import { amedasQualityLabels, dataFormat, qualityLabels } from '../data-format';
import { type Cell, type Locale, link, type Quantity, type Reading, type Section } from '../model';

const directions: Record<string, string> = {
  N: '北',
  NNE: '北北東',
  NE: '北東',
  ENE: '東北東',
  E: '東',
  ESE: '東南東',
  SE: '南東',
  SSE: '南南東',
  S: '南',
  SSW: '南南西',
  SW: '南西',
  WSW: '西南西',
  W: '西',
  WNW: '西北西',
  NW: '北西',
  NNW: '北北西',
  calm: '静穏',
  variable: '風向不定',
};

const currentFields = [
  { element: 'temperature', key: 'temperature', ja: '気温', en: 'Air temperature', unit: '°C' },
  { element: 'wind', key: 'windDirection', ja: '風向', en: 'Wind direction' },
  { element: 'wind', key: 'windSpeed', ja: '風速', en: 'Wind speed', unit: 'm/s' },
] as const;
// Stations report these only where they have the instruments, so the readings decide the columns.
const reportedFields = [
  { key: 'relativeHumidity', ja: '相対湿度', en: 'Relative humidity', unit: '%' },
  { key: 'sunshineDuration', ja: '日照時間', en: 'Sunshine duration', unit: 'h' },
  { key: 'presentWeather', ja: '天気', en: 'Weather' },
  { key: 'visibility', ja: '視程', en: 'Visibility', unit: 'm' },
] as const;
const extremeFields = [
  { element: 'temperature', key: 'temperatureMax', ja: '最高気温', en: 'Maximum temperature', unit: '°C' },
  { element: 'temperature', key: 'temperatureMin', ja: '最低気温', en: 'Minimum temperature', unit: '°C' },
  { element: 'wind', key: 'windMax', ja: '最大風速', en: 'Maximum wind speed', unit: 'm/s' },
  { element: 'wind', key: 'gustMax', ja: '最大瞬間風速', en: 'Maximum gust', unit: 'm/s' },
] as const;
type WeatherRow = { weather?: WeatherBlock; dayExtremes?: DayExtremes };

/** Formats one station's AMeDAS weather. Pass the weather blocks shown on the page to choose the reported columns. */
export function stationWeather(station: Station, lang: Locale, shown: (WeatherBlock | undefined)[] = []) {
  const { t, tr, labels, reportingDate, timeLabel, timestamp } = dataFormat(lang);
  const reported = reportedFields.filter((field) => shown.some((weather) => weather?.[field.key]));
  const current = currentFields.filter((field) => station.elements.includes(field.element));
  const columns = [...current, ...reported];
  const extremes = extremeFields.filter((field) => station.elements.includes(field.element));
  const periodLabel = t('極値の対象日・集計時刻', 'Extremes reporting day and reference time');
  const noData = t('未取得', 'Not collected');
  const direction = (code: string) => (lang === 'ja' ? (directions[code] ?? code) : code);
  const qualityText = (code: number | null | undefined, aqc: boolean, notObserved = false) => {
    if (code == null) return undefined;
    // A not-observed cell already states its condition, so its quality code stands alone.
    const meaning = notObserved ? undefined : (aqc ? amedasQualityLabels : qualityLabels)[code];
    return (aqc ? 'AQC ' : '') + code + (meaning ? ' (' + tr(meaning) + ')' : '');
  };
  const reading = (
    m: WeatherReading<number, Quantity['unit']> | WeatherReading<string> | PresentWeatherReading | undefined,
    sourceUrl: string | null | undefined,
    aqc: boolean,
  ): Reading => {
    let value: Reading['value'] = noData;
    if (m) {
      if (m.state === 'not_observed') value = t('観測なし', 'Not observed');
      else if (m.value == null) value = t('欠測', 'Missing');
      else if (typeof m.value === 'string') value = direction(m.value);
      else if ('label' in m) {
        value = m.label ? m.label + t('（' + m.value + '）', ' (' + m.value + ')') : t('コード ', 'Code ') + m.value;
      } else if (m.unit !== 'compass') value = { kind: 'quantity', value: m.value, unit: m.unit };
    }
    const quality = qualityText(m?.quality, aqc, m?.state === 'not_observed');
    return {
      kind: 'reading',
      value,
      quality,
      notice: m?.value != null && m.quality !== (aqc ? 0 : 8) ? quality : undefined,
      source: sourceUrl
        ? link(aqc ? t('気象庁 アメダス', 'JMA AMeDAS') : t('気象庁 最新データCSV', 'JMA latest data CSV'), sourceUrl)
        : undefined,
    };
  };
  const qualified = (cell: Cell, code: number | null | undefined): Cell => {
    const quality = qualityText(code, false);
    return quality ? { kind: 'parts', parts: [cell, ' · ', t('品質 ', 'Quality '), quality] } : cell;
  };
  const occurred = (m?: ExtremeReading) => qualified(timestamp(m?.occurredAt ?? null), m?.timeQuality);
  const peakDirection = (m?: ExtremeReading) =>
    qualified(m?.direction ? direction(m.direction) : '—', m?.directionQuality);
  const report = (e?: DayExtremes): Cell =>
    e?.reportingDate
      ? {
          kind: 'parts',
          parts: [reportingDate(e.reportingDate), t(' ／ ', ' / as of '), timestamp(e.asOf)],
        }
      : '—';
  const sections = ({ weather, dayExtremes }: WeatherRow): Section[] => {
    const results: Section[] = [];
    for (const element of ['temperature', 'wind'] as const) {
      if (!station.elements.includes(element)) continue;
      const wind = element === 'wind';
      results.push({
        heading: wind ? t('風', 'Wind') : t('気温', 'Temperature'),
        table: {
          headers: [
            labels.metric,
            t('値・品質・データソース', 'Value, quality and source'),
            t('観測・記録時刻', 'Observation or occurrence time'),
            ...(wind ? [t('極値を記録した時の風向', 'Direction at maximum')] : []),
          ],
          rows: [
            ...current
              .filter((f) => f.element === element)
              .map((f) => [
                t(f.ja, f.en),
                reading(weather?.[f.key], weather?.sourceUrl, true),
                timestamp(weather?.observedAt ?? null),
                ...(wind ? ['—'] : []),
              ]),
            ...extremes
              .filter((f) => f.element === element)
              .map((f) => {
                const m = dayExtremes?.[f.key];
                return [
                  t(f.ja, f.en),
                  reading(m, m?.sourceUrl, false),
                  occurred(m),
                  ...(wind ? [peakDirection(m)] : []),
                ];
              }),
          ],
        },
        paragraphs:
          dayExtremes?.reportingDate && dayExtremes.asOf
            ? [
                t(
                  timeLabel(dayExtremes.reportingDate) + '分の極値（' + timeLabel(dayExtremes.asOf) + ' 時点）。',
                  'Extremes for ' +
                    timeLabel(dayExtremes.reportingDate) +
                    ', as of ' +
                    timeLabel(dayExtremes.asOf) +
                    '.',
                ),
              ]
            : [],
      });
    }
    if (reported.length) {
      const names = reported.map((f) => t(f.ja, f.en.toLowerCase()));
      const heading = lang === 'ja' ? names.join('・') : new Intl.ListFormat('en').format(names);
      results.push({
        heading: heading.charAt(0).toUpperCase() + heading.slice(1),
        table: {
          headers: [labels.metric, t('値・品質・データソース', 'Value, quality and source'), labels.observed],
          rows: reported.map((f) => [
            t(f.ja, f.en),
            reading(weather?.[f.key], weather?.sourceUrl, true),
            timestamp(weather?.observedAt ?? null),
          ]),
        },
        paragraphs: reported.some((f) => f.key === 'sunshineDuration')
          ? [
              t(
                '日照時間は表示時刻までの1時間分です。地点によっては、気象庁が衛星データなどから推計した値です。',
                'Sunshine duration covers the hour ending at the time shown. At some stations, JMA estimates it using satellite data.',
              ),
            ]
          : [],
      });
    }
    return results;
  };
  const historyDetails = ({ dayExtremes }: WeatherRow): Cell[] => {
    if (!extremes.length) return [];
    return [
      report(dayExtremes),
      ...extremes.map((f) => {
        const m = dayExtremes?.[f.key];
        const parts: Cell[] = [reading(m, m?.sourceUrl, false)];
        if (m) {
          parts.push(t(' ／ 記録時刻 ', ' / Occurred '), occurred(m));
          if (f.element === 'wind') parts.push(t(' ／ 風向 ', ' / Direction '), peakDirection(m));
        }
        return { kind: 'parts' as const, parts };
      }),
    ];
  };
  return {
    sections,
    historyDetails,
    active: current.length > 0,
    currentLabels: columns.map((f) => t(f.ja, f.en)),
    detailLabels: extremes.length ? [periodLabel, ...extremes.map((f) => t(f.ja, f.en))] : [],
    currentCells: (weather?: WeatherBlock) => columns.map((f) => reading(weather?.[f.key], weather?.sourceUrl, true)),
    variables: [...columns, ...extremes].map((f) => ({
      '@type': 'PropertyValue',
      name: f.en,
      ...('unit' in f ? { unitText: f.unit } : {}),
    })),
  };
}
