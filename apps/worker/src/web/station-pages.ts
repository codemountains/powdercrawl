import {
  dailyHistoryDayChoices, dailyHistoryDefaultDays, dailyHistoryLimitDays, defaultHistoryHours, hasReading, historyHourChoices, snowfallHours,
  type Metric, type Observation, type Station,
} from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { comparisonCutoff, comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time'
import { jma } from '@powdercrawl/snow-data/jma/source'
import { masterSource } from '@powdercrawl/snow-data/stations/master'
import { dataFormat, coverage, qualityLabels, schema, timestamp, type MetricKind } from './data-format'
import { integerParam, numericParam } from './params'
import {
  link, regionRanking, stationPath, stationViews, translator,
  type Cell, type Link, type Locale, type Page, type PageContext, type Section, type StationView,
} from './model'

const hourlySources = [jma, 'https://www.jma.go.jp/bosai/amedas/']

function stationViewLabels(lang: Locale): Record<StationView, string> {
  const t = translator(lang)
  return { '': t('最新', 'Latest'), '/hourly': t('1時間ごと', 'Hourly'), '/daily': t('日ごと', 'Daily'), '/statistics': t('期間統計', 'Statistics') }
}

/** Parts shared by the pages of one station. */
function stationKit({ path, url, lang }: PageContext, id: string) {
  const f = dataFormat(lang)
  const { t, labels, href, stationCell, prefectureLink } = f
  const viewLabels = stationViewLabels(lang)
  // The current tab keeps the query that selects its window.
  const navigation: Link[] = stationViews.map(view => {
    const target = stationPath(id, view)
    return { ...link(viewLabels[view], href(target) + (path === target ? url.search : '')), current: path === target }
  })
  const stationFacts = (s: Station) => [
    { label: t('観測所番号', 'Station number'), value: s.id },
    { label: labels.prefecture, value: prefectureLink(s) },
  ]
  const availablePeriod = (from: string | null, to: string | null): Cell => {
    if (!from || !to) return t('期間内に保存された観測値はありません。', 'No observations stored in this window.')
    return from === to ? timestamp(from) : { kind: 'parts', parts: [timestamp(from), ' – ', timestamp(to)] }
  }
  const location = (s: Station): Section => ({
    heading: t('観測地点', 'Observation site'),
    table: {
      headers: [labels.station, t('所在地', 'Address'), labels.prefecture, t('緯度・経度', 'Latitude, longitude'), labels.elevation],
      rows: [[stationCell(s), s.address, prefectureLink(s), s.latitude.toFixed(5) + ', ' + s.longitude.toFixed(5), s.elevation + ' m']],
    },
  })
  // 1-hour snowfall comes from AMeDAS and the other metrics from the CSV; show both times when they differ.
  const updateTimes = (csvMetrics: string) => (hourly: string | null, csv: string | null): Cell =>
    hourly === csv ? timestamp(csv) : { kind: 'parts', parts: [
      t('1時間降雪量 ', '1-hour snowfall '), timestamp(hourly), ' / ', csvMetrics + ' ', timestamp(csv),
    ] }
  const periodSnowfall = (hours: number) => t(hours + '時間降雪量', hours + '-hour snowfall')
  const fetched = t('取得時刻', 'Fetched')
  return { ...f, navigation, stationFacts, availablePeriod, location, updateTimes, periodSnowfall, fetched }
}

export async function stationDirectoryPage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, href, stationCell, prefectureLink } = dataFormat(lang)
  const query = url.searchParams
  const term = (query.get('q') ?? '').trim()
  const region = query.get('region') || undefined
  const area = resolveRegionFilter(region)
  if (!area) throw new RangeError('Unknown region')
  const stations = await data.listStations({ query: term, region })
  return {
    title: t('積雪観測所一覧', 'Snow station directory'),
    description: t('気象庁が積雪を観測する地点を収録しています。', 'JMA stations that measure snow depth in Japan.'),
    dataset: { isBasedOn: masterSource },
    dataView: {
      schemaType: 'CollectionPage',
      navigation: [link(t('地域から探す', 'Browse by region'), href('/regions'))],
      facts: [
        { label: labels.area, value: area[lang] },
        ...(term ? [{ label: t('検索語', 'Search term'), value: term }] : []),
        { label: t('観測所数', 'Station count'), value: String(stations.length) },
        { label: labels.source, value: link(labels.stationDirectory, masterSource) },
      ],
    },
    sections: [
      {
        heading: t('該当する観測所', 'Matching stations'),
        paragraphs: stations.length === 0 ? [t('この条件に該当する観測所はありません。', 'No stations match this query.')] : [],
        table: { headers: [labels.station, labels.prefecture, labels.elevation], rows: stations.map(s => [stationCell(s), prefectureLink(s), s.elevation + ' m']) },
      },
    ],
  }
}

export async function stationDailyPage(ctx: PageContext, id: string): Promise<Page | null> {
  const { t, labels, href, name, reportingDate, annotatedMetric, navigation, stationFacts, availablePeriod, location, fetched } = stationKit(ctx, id)
  const days = integerParam(ctx.url.searchParams, 'days', dailyHistoryDefaultDays, dailyHistoryLimitDays)
  const result = await ctx.data.dailyHistory(id, days)
  if (!result) return null
  const s = result.station
  return {
    title: name(s) + t('の積雪と降雪量（日ごと）', ' daily snow depth and snowfall'),
    description: t('前日までの日別の最大値です。降雪量は、その日の各時刻から24時間さかのぼった値を使います。', 'Daily maxima through yesterday (JST). Snowfall is the largest 24-hour total ending on each date.'),
    dataset: schema(['Daily maximum snow depth', 'Daily maximum of rolling 24-hour snowfall'], s, coverage(result.availableFrom, result.availableTo)),
    dataView: { navigation, facts: [
      ...stationFacts(s),
      { label: t('表示期間', 'Requested window'), value: days + t('日間', days === 1 ? ' day' : ' days') },
      { label: t('取得済みの期間（JST）', 'Available dates (JST)'), value: availablePeriod(result.availableFrom, result.availableTo) },
    ] },
    sections: [
      { heading: t('日ごとの最大値', 'Daily maxima'),
        controls: dailyHistoryDayChoices.map(d => ({ ...link(d + t('日間', ' days'), href(ctx.path) + '?days=' + d), current: d === days })),
        table: { presentation: 'daily', headers: [t('対象日（JST）', 'Date (JST)'), t('日最深積雪', 'Maximum snow depth'),
          t('24時間降雪量の日最大値', 'Maximum 24-hour snowfall'), fetched, labels.published],
        rows: result.observations.toReversed().map(o => [reportingDate(o.date), annotatedMetric(o.snowDepthMax, 'snowDepth'),
          annotatedMetric(o.snowfall24hMax, 'snowfall'), timestamp(o.fetchedAt), timestamp(o.publishedAt)]) } },
      location(s),
    ],
  }
}

export async function stationHourlyPage(ctx: PageContext, id: string): Promise<Page | null> {
  const {
    t, labels, href, name, observedTime, annotatedMetric, navigation, stationFacts, availablePeriod, location, updateTimes, periodSnowfall, fetched,
  } = stationKit(ctx, id)
  const hours = integerParam(ctx.url.searchParams, 'hours', defaultHistoryHours, historyLimitHours)
  const result = await ctx.data.history(id, hours)
  if (!result) return null
  const s = result.station
  const times = updateTimes(t('積雪深・24時間降雪量', 'Depth and 24-hour snowfall'))
  return {
    title: name(s) + t('の積雪と降雪量（1時間ごと）', ' hourly snow depth and snowfall'),
    description: t('各時刻の積雪深と、その時刻までの1時間・24時間に降った雪の量です。', 'Snow depth at each hour, alongside snowfall in the preceding hour and 24 hours.'),
    dataset: {
      ...schema(['Snow depth', '1-hour snowfall', '24-hour snowfall'], s, coverage(result.availableFrom, result.availableTo)),
      isBasedOn: hourlySources,
    },
    dataView: { navigation, facts: [
      ...stationFacts(s),
      { label: t('表示期間', 'Requested window'), value: hours + t('時間', hours === 1 ? ' hour' : ' hours') },
      { label: t('取得済みの期間', 'Available observations'), value: availablePeriod(result.availableFrom, result.availableTo) },
    ] },
    sections: [
      { heading: t('時間ごとの観測値', 'Hourly observations'),
        controls: historyHourChoices.map(h => ({
          ...link(h === 24 ? t('24時間', '24 hours') : h / 24 + t('日間', ' days'), href(ctx.path) + '?hours=' + h), current: h === hours,
        })),
        table: {
          presentation: 'hourly',
          headers: [labels.observed, labels.snowDepth, periodSnowfall(1), periodSnowfall(24), fetched, labels.published],
          rows: result.observations.toReversed().map(o => [
            observedTime(o.observedAt),
            annotatedMetric(o.snowDepth, 'snowDepth'),
            annotatedMetric(o.snowfall1h, 'snowfall'), annotatedMetric(o.snowfall24h, 'snowfall'),
            times(o.snowfall1h.fetchedAt, o.fetchedAt), times(o.snowfall1h.publishedAt, o.publishedAt)]),
        },
      }, location(s),
    ],
  }
}

export async function stationLatestPage(ctx: PageContext, id: string): Promise<Page | null> {
  const {
    t, tr, labels, href, name, observedTime, reportingDate, value, quality, isNormalQuality, metricSource, metric,
    navigation, stationFacts, location, periodSnowfall, fetched,
  } = stationKit(ctx, id)
  const result = await ctx.data.latest(id)
  if (!result) return null
  const { station: s, observation: obs, seasonSnowfall } = result
  const depth = labels.snowDepth
  const hourlySnowfall = periodSnowfall(1)
  const snowfall = periodSnowfall(24)
  const csvMetrics = t('積雪深・3〜72時間の降雪量', 'Depth and 3–72-hour snowfall')
  const stationName = name(s)
  const { prefecture } = s
  const summaryReading = (m: Metric, kind: MetricKind): Cell => ({
    kind: 'reading', value: value(m, kind),
    quality: hasReading(m) && m.quality !== null && !isNormalQuality(m) ? quality(m) : undefined,
  })
  const time = observedTime(obs.observedAt)
  const summaryTime: Cell = obs.observedAt && Date.parse(obs.observedAt) < comparisonCutoff(ctx.data.now)
    ? { kind: 'parts', parts: [time, t('（' + comparisonWindowHours + '時間超前）', ' (over ' + comparisonWindowHours + ' hours old)')] } : time
  const metricRow = (label: string, m: Metric, kind: MetricKind, observedAt: string | null): Cell[] => [
    label, { kind: 'reading', value: value(m, kind) }, hasReading(m) ? observedTime(observedAt) : '—',
    quality(m), m.sourceUrl ? link(metricSource(m), m.sourceUrl) : '—',
  ]
  const endpoint = ({ observedAt, snowDepth }: Pick<Observation, 'observedAt' | 'snowDepth'>): Cell => {
    const reading = value(snowDepth, 'snowDepth')
    const code = snowDepth.quality
    const note = code !== null && code >= 2 && code <= 5 ? qualityLabels[code] : undefined
    return { kind: 'parts', parts: [timestamp(observedAt), ' ', {
      kind: 'reading', value: reading, quality: note && tr(note),
      source: snowDepth.sourceUrl ? link(metricSource(snowDepth), snowDepth.sourceUrl) : undefined,
    }] }
  }
  const signedChange = (value: number) => (value > 0 ? '+' : '') + value + ' cm'
  const observedRows = result.snowDepthChanges.flatMap(({ hours, observedSpan }) => {
    if (!observedSpan) return []
    return [[
      t(hours / 24 + '日間のうち', 'Within ' + hours / 24 + ' days'),
      signedChange(observedSpan.value), endpoint(observedSpan.start), endpoint(observedSpan.end),
    ]]
  })
  return {
    title: t(stationName + '（' + prefecture + '）の積雪深・24時間降雪量',
      stationName + ', ' + prefecture + ' – snow depth and 24-hour snowfall'),
    description: t('気象庁の' + stationName + '観測所（' + prefecture + '、標高' + s.elevation + ' m）での積雪深と、過去24時間に降った雪の量です。',
      'Snow depth and snowfall over the past 24 hours at the JMA station in ' + stationName + ', ' + prefecture + ' (elevation ' + s.elevation + ' m).'),
    dataset: {
      ...schema(['Snow depth', '1-hour snowfall', ...snowfallHours.map(h => h + '-hour snowfall'), 'Season snowfall total', 'Snow depth change'], s),
      isBasedOn: hourlySources,
    },
    dataView: { navigation, facts: [
      { label: depth, value: summaryReading(obs.snowDepth, 'snowDepth') },
      { label: snowfall, value: summaryReading(obs.snowfall24h, 'snowfall') },
      { label: t('積雪深・24時間降雪量の基準時刻', 'Reference time for depth and 24-hour snowfall'), value: summaryTime },
      ...stationFacts(s),
    ] },
    sections: [
      { heading: t('積雪深と降雪量', 'Snow depth and snowfall'), table: {
        presentation: 'latest',
        headers: [labels.metric, labels.value, labels.observed, labels.quality, labels.source],
        rows: [metricRow(depth, obs.snowDepth, 'snowDepth', obs.observedAt),
          metricRow(hourlySnowfall, obs.snowfall1h, 'snowfall', obs.snowfall1h.observedAt),
          metricRow(snowfall, obs.snowfall24h, 'snowfall', obs.observedAt)],
      } },
      { heading: t('期間別の降雪量', 'Snowfall by period'), table: {
        headers: [labels.period, labels.value, labels.observed, labels.quality, labels.source],
        rows: obs.snowfallPeriods.map(reading => metricRow(periodSnowfall(reading.hours), reading, 'snowfall', obs.observedAt)),
      } },
      { heading: t('シーズン累積降雪量', 'Season snowfall total'),
        ...(seasonSnowfall ? { table: {
          headers: [t('起算日（JST）', 'Start date (JST)'), t('集計終了日（JST）', 'Through (JST)'),
            t('気象庁の累積値', 'JMA total'), fetched, labels.published],
          rows: [[timestamp(seasonSnowfall.startDate), reportingDate(seasonSnowfall.endDate, true), metric(seasonSnowfall, 'snowfall', 'visible'),
            timestamp(seasonSnowfall.fetchedAt), timestamp(seasonSnowfall.publishedAt)]],
        } } : { paragraphs: [t('この観測所のシーズン累積値はまだ取得されていません。', 'No season total is available for this station yet.')] }) },
      { heading: t('積雪深の変化', 'Snow depth change'),
        paragraphs: [t('Powdercrawlが終了時の積雪深から開始時の積雪深を引いて計算します。', 'Powdercrawl calculates the change by subtracting the starting snow depth from the ending snow depth.')],
        table: {
          headers: [t('比較期間', 'Period'), t('変化量', 'Change'), t('開始時の積雪深', 'Starting snow depth'), t('終了時の積雪深', 'Ending snow depth')],
          rows: result.snowDepthChanges.map(change => [
            t(change.hours / 24 + '日前比', change.hours / 24 + '-day change'),
            change.value === null ? t('算出不可', 'Unavailable') : signedChange(change.value) + (change.zeroAssumedAt ? t('（参考値）', ' (estimate)') : ''),
            endpoint(change.start), endpoint(change.end),
          ]),
        } },
      ...(observedRows.length ? [{ heading: t('観測で確認できた変化', 'Change between available observations'),
        paragraphs: [t('対象期間内の最初と最後の有効な観測値を使って、その2時点間の積雪深の変化を示します。', 'The change covers the first and last valid snow depth readings available within each period.')],
        table: { headers: [t('対象期間', 'Period'), t('実測値の差', 'Observed change'), t('最初の実測', 'First reading'), t('最後の実測', 'Last reading')], rows: observedRows },
      }] : []),
      { heading: t('観測と更新', 'Observation and update times'), table: {
        headers: [labels.metric, labels.observed, fetched, labels.published],
        rows: [
          [hourlySnowfall, timestamp(obs.snowfall1h.observedAt), timestamp(obs.snowfall1h.fetchedAt), timestamp(obs.snowfall1h.publishedAt)],
          [csvMetrics, timestamp(obs.observedAt), timestamp(obs.fetchedAt), timestamp(obs.publishedAt)],
        ],
      } }, { ...location(s), links: [link(t('地域の24時間降雪量ランキング', 'Regional 24-hour snowfall ranking'), href(regionRanking(s.prefectureId)))] },
    ],
  }
}

export async function stationStatisticsPage({ data, path, url, lang }: PageContext, id: string): Promise<Page | null> {
  const { t, labels, href, name, stationCell, observedTime } = dataFormat(lang)
  const result = await data.statistics(id, numericParam(url.searchParams, 'hours'))
  if (!result) return null
  const { station, hours, start, end, snowDepth } = result
  const viewLabels = stationViewLabels(lang)
  const amount = (value: number | null): Cell => value === null ? t('算出不可', 'Unavailable') : { kind: 'quantity', unit: 'cm', value }
  return {
    title: name(station) + t('の積雪深の期間統計', ' snow depth statistics'),
    description: t('指定期間の毎時積雪深のうち、気象庁の品質8・5の観測値から最小・最大・平均を計算しています。',
      'Minimum, maximum and mean of hourly snow depth readings with JMA quality 8 or 5 during the requested period.'),
    dataset: schema(['Minimum snow depth', 'Maximum snow depth', 'Mean snow depth'], station, coverage(start, end)),
    dataView: { facts: [
      { label: labels.station, value: stationCell(station) },
      { label: t('対象の観測時刻', 'Observation hours'), value: { kind: 'parts', parts: [timestamp(start), ' – ', timestamp(end)] } },
      { label: labels.period, value: hours + t('時間', ' hours') },
      { label: t('最後の有効な観測', 'Last valid observation'), value: result.lastValidObservedAt
        ? observedTime(result.lastValidObservedAt) : t('有効な観測なし', 'No valid observations') },
      { label: labels.source, value: link(t('気象庁', 'JMA'), result.source) },
    ], navigation: [
      // The hourly tab opens the same window of readings that these statistics summarize.
      link(viewLabels[''], station.url), link(viewLabels['/hourly'], result.historyUrl),
      link(viewLabels['/daily'], station.url + '/daily'), { ...link(viewLabels['/statistics'], result.url), current: true },
    ] },
    sections: [{ heading: t('有効な実測値による集計', 'Statistics from valid readings'),
      controls: historyHourChoices.map(n => ({ ...link(n + t('時間', ' h'), href(path) + '?hours=' + n), current: n === hours })),
      table: { headers: [labels.metric, labels.value], rows: [
        [t('最小積雪深', 'Minimum snow depth'), amount(snowDepth.min)],
        [t('最大積雪深', 'Maximum snow depth'), amount(snowDepth.max)],
        [t('平均積雪深', 'Mean snow depth'), amount(snowDepth.mean)],
        [t('有効観測数 / 期待観測数', 'Valid / expected readings'), snowDepth.validCount + ' / ' + snowDepth.expectedCount],
        [t('充足率', 'Coverage'), (snowDepth.coverage * 100).toLocaleString(lang, { maximumFractionDigits: 2 }) + '%'],
        [t('準正常値（品質5）の観測数', 'Quasi-normal readings (quality 5)'), String(snowDepth.quasiNormalCount)],
      ] },
      links: [link(t('集計に使った毎時の観測値とデータソース', 'Hourly readings and their sources'), result.historyUrl)],
    }],
  }
}
