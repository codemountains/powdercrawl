import type { HistoricalWeather, LatestHistoricalWeather } from '@powdercrawl/snow-data/query';
import { calendarDate, dataFormat, qualityLabels } from '../data-format';
import { type Locale, link, type Reading, type Section } from '../model';

const fields = [
  { key: 'weather', ja: '天気', en: 'Weather' },
  { key: 'relativeHumidity', ja: '相対湿度', en: 'Relative humidity', unit: '%' },
  { key: 'sunshineDuration', ja: '日照時間', en: 'Sunshine duration', unit: 'h' },
] as const;

// Codes 0, 1 and 2 have different meanings in the historical download and the current JMA CSV.
const historicalQualityLabels: typeof qualityLabels = {
  ...qualityLabels,
  0: ['観測・統計項目ではない', 'not an observed or statistical element'],
  1: ['欠測', 'missing'],
  2: ['疑問値', 'questionable'],
};

export function historicalWeatherFormat(lang: Locale) {
  const { t, tr, labels, timestamp } = dataFormat(lang);
  const headers = fields.map((field) => t(field.ja, field.en));
  const reading = (field: (typeof fields)[number], data?: HistoricalWeather): Reading => {
    const metric = data?.[field.key];
    const collected = metric && metric.state !== 'pending' && metric.state !== 'not_collected';
    let value: Reading['value'] =
      metric?.state === 'pending' ? t('翌朝反映', 'Due next morning') : t('未取得', 'Not collected');
    if (collected) {
      if (metric.value !== null) {
        if (field.key === 'weather') {
          const code = String(metric.value);
          const label = data?.weather.label;
          value = label ? t(label + '（' + code + '）', label + ' (' + code + ')') : t('コード ', 'Code ') + code;
        } else {
          value = { kind: 'quantity', value: metric.value, unit: field.unit };
        }
      } else if (metric.state === 'not_observed') value = t('観測なし', 'Not observed');
      else if (metric.noPhenomenon === 1) value = t('日照なし', 'No sunshine');
      else value = metric.quality === 1 ? t('欠測', 'Missing') : t('値なし', 'No value');
    }
    const quality = metric?.quality;
    const meaning = quality == null ? undefined : tr(historicalQualityLabels[quality]);
    const notes = [];
    // A not-observed cell already states its condition, so its quality code stands alone.
    if (meaning) notes.push(metric?.state === 'not_observed' ? String(quality) : quality + ' (' + meaning + ')');
    if (metric?.noPhenomenon === 1 && metric.value !== null) notes.push(t('日照なし', 'No sunshine'));
    return {
      kind: 'reading',
      value,
      quality: notes.join(' · ') || undefined,
      notice: metric?.value != null && quality !== 8 && meaning ? meaning : undefined,
      source: data && collected ? link(t('気象庁 時別値CSV', 'JMA hourly CSV'), data.sourceUrl) : undefined,
    };
  };
  return {
    headers,
    variables: fields.map((field) => ({
      '@type': 'PropertyValue',
      name: field.en,
      ...('unit' in field ? { unitText: field.unit } : {}),
    })),
    cells: (data?: HistoricalWeather) => fields.map((field) => reading(field, data)),
    section: (data?: LatestHistoricalWeather): Section => ({
      heading: t('天気・相対湿度・日照時間', 'Weather, relative humidity and sunshine duration'),
      paragraphs: [
        data?.latestCollectedReportingDate
          ? t(
              'この地点で取得済みの最新の時別値CSVは、' +
                calendarDate(data.latestCollectedReportingDate, lang) +
                '（JST）分です。',
              'The latest hourly CSV collected for this station covers ' +
                calendarDate(data.latestCollectedReportingDate, lang) +
                ' (JST).',
            )
          : t(
              'この地点の時別値CSVは保存期間内に取得されていません。',
              'No hourly CSV has been collected for this station in the retained window.',
            ),
        t(
          '日照時間は表示時刻までの1時間分です。地点によっては、気象庁が衛星データなどから推計した値です。',
          'Sunshine duration covers the hour ending at the time shown. At some stations, JMA estimates it using satellite data.',
        ),
      ],
      table: {
        headers: [
          labels.metric,
          t('値・品質・データソース', 'Value, quality and source'),
          t('最終観測時刻', 'Last observed'),
        ],
        rows: fields.map((field, index) => [
          headers[index],
          reading(field, data),
          timestamp(data?.[field.key].observedAt ?? null),
        ]),
      },
    }),
  };
}
