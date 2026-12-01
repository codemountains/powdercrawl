import { dailyHistoryDefaultDays, dailyHistoryLimitDays, type Metric, type Observation, type SnowData, type Station } from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time'
import { jma } from '@powdercrawl/snow-data/jma/source'
import { masterSource } from '@powdercrawl/snow-data/stations/master'
import { areaByName, prefectures } from '@powdercrawl/snow-data/stations/regions'
import { link, localPath, rankingOverviewLimit, rankingPath, regionRanking, type Cell, type Locale, type Page, type Quantity, type Reading, type Section, type StationCell } from './model'

const freshLabels: Record<Metric['freshness'], [string, string]> = {
  fresh: ['通常', 'fresh'], delayed: ['遅延', 'delayed'], stale: ['期限切れ', 'stale'],
  missing: ['欠測', 'missing'], out_of_season: ['季節休止', 'out of season'], not_observed: ['観測対象外', 'not observed'],
}
const qualityLabels: Record<number, [string, string]> = {
  8: ['正常値', 'normal'], 5: ['準正常値・注意', 'quasi-normal, caution'], 4: ['資料不足値', 'insufficient data'],
  3: ['疑問値', 'questionable'], 2: ['利用不適値', 'unsuitable'], 1: ['資料なし', 'unreported'], 0: ['統計しない', 'not calculated'],
}
const amedasQualityLabels: Record<number, [string, string]> = {
  0: ['正常値', 'normal'], 1: ['準正常値・注意', 'quasi-normal, caution'],
  2: ['品質上の理由で非表示', 'withheld for quality'], 3: ['品質上の理由で非表示', 'withheld for quality'],
  4: ['資料不足値', 'insufficient data'], 5: ['休止中', 'suspended'], 6: ['欠測', 'missing'], 7: ['観測対象外', 'not observed'],
}
const hourlySources = [jma, 'https://www.jma.go.jp/bosai/amedas/']

function integer(params: URLSearchParams, name: string, defaultValue: number, max: number) {
  const input = params.get(name)
  if (input === null) return defaultValue
  const value = Number(input)
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError(name)
  return value
}

// Use JST throughout the page, independent of the Worker's default timezone.
function timestamp(iso: string | null): Cell {
  if (!iso) return '—'
  const label = iso.length === 10 ? iso : new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ') + ' JST'
  return { kind: 'time', iso, label }
}

function schema(variables: string[], place: Station | string, coverage?: string | null) {
  return {
    variableMeasured: variables.map(name => ({ '@type': 'PropertyValue', name, unitText: 'cm' })),
    spatialCoverage: typeof place === 'string' ? { '@type': 'Place', name: place } : {
      '@type': 'Place', name: place.name, alternateName: place.nameEn || undefined, identifier: place.id, address: place.address,
      geo: { '@type': 'GeoCoordinates', latitude: place.latitude, longitude: place.longitude, elevation: place.elevation },
    },
    ...(coverage && { temporalCoverage: coverage }),
  }
}

function coverage(from: string | null, to: string | null) {
  if (!from || !to) return null
  return from === to ? from : from + '/' + to
}

export async function dataPage(data: SnowData, path: string, url: URL, lang: Locale): Promise<Page | null> {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const tr = (labels: [string, string]) => t(...labels)
  const href = (target: string) => localPath(target, lang)
  const name = (station: Station) => lang === 'en' && station.nameEn ? station.nameEn : station.name
  const stationCell = (s: Station): StationCell => ({ kind: 'station', name: name(s), number: s.id, url: s.url })
  const regionLink = (s: Station) => link(areaByName(s.prefectureId)?.[lang] ?? s.prefecture, href('/regions/' + s.prefectureId))
  const stationLabel = t('観測所（番号）', 'Station (number)')
  const depth = t('積雪深', 'Snow depth')
  const hourlySnowfall = t('公式1時間降雪量', 'Official 1-hour snowfall')
  const snowfall = t('公式24時間降雪量', 'Official 24-hour snowfall')
  const published = t('公開時刻', 'Published')
  const readTime = t('取得時刻', 'Fetched')
  const refTime = t('観測時刻', 'Observed')
  const regionLabel = t('対象地域', 'Area')
  const stationMaster = link(t('気象庁の観測所一覧', 'JMA station directory'), masterSource)
  const elevation = t('標高', 'Elevation')
  const query = url.searchParams
  const status = (m: Metric) => tr(freshLabels[m.freshness])
  const value = (m: Metric): Quantity | string => {
    if (m.state === 'no_phenomenon') return t('現象なし', 'No snow phenomenon')
    if (m.state !== 'observed') return tr(freshLabels[m.state])
    return m.value === null ? tr(freshLabels.missing) : { kind: 'quantity', value: m.value, unit: m.unit }
  }
  const isAmedas = (m: Metric) => 'qualitySystem' in m && m.qualitySystem === 'amedas_aqc'
  const quality = (m: Metric) => {
    if (m.quality === null) return '—'
    const amedas = isAmedas(m)
    const label = (amedas ? amedasQualityLabels : qualityLabels)[m.quality]
    return (amedas ? 'AQC ' : '') + m.quality + (label ? ' (' + tr(label) + ')' : '')
  }
  const metricSource = (m: Metric) => isAmedas(m)
    ? t('気象庁アメダス', 'JMA AMeDAS') : t('気象庁CSV', 'JMA CSV')
  const metric = (m: Metric, notes: 'compact' | 'visible' = 'compact'): Reading => ({
    kind: 'reading', value: value(m), freshness: m.value !== null || m.state === 'no_phenomenon' ? status(m) : undefined,
    quality: m.quality === null ? undefined : quality(m),
    source: m.sourceUrl ? link(metricSource(m), m.sourceUrl) : undefined,
    collapseNotes: notes === 'compact' && m.state === 'observed' && m.value !== null &&
      m.freshness === 'fresh' && m.quality === (isAmedas(m) ? 0 : 8),
  })
  const annotatedMetric = (m: Metric, showFreshness: boolean): Reading => {
    const reading = metric(m, 'visible')
    const notes: string[] = []
    if (m.value !== null && m.quality !== null && m.quality !== (isAmedas(m) ? 0 : 8)) {
      const meaning = (isAmedas(m) ? amedasQualityLabels : qualityLabels)[m.quality]
      notes.push(meaning ? tr(meaning) : quality(m))
    }
    if (showFreshness && (m.freshness === 'delayed' || m.freshness === 'stale')) notes.push(status(m))
    return { ...reading, notice: notes.join(' · ') }
  }
  const location = (s: Station): Section => ({
    heading: t('観測地点', 'Observation site'),
    table: {
      headers: [stationLabel, t('所在地', 'Address'), t('都道府県', 'Prefecture'), t('緯度・経度', 'Latitude, longitude'), elevation],
      rows: [[stationCell(s), s.address, regionLink(s), s.latitude.toFixed(5) + ', ' + s.longitude.toFixed(5), s.elevation + ' m']],
    },
  })
  const csvMetrics = t('積雪深・24時間降雪量', 'Depth and 24-hour snowfall')
  const updateTimes = (hourly: string | null, csv: string | null): Cell => hourly === csv ? timestamp(csv)
    : { kind: 'parts', parts: [t('1時間降雪量 ', '1-hour snowfall '), timestamp(hourly), ' / ', csvMetrics + ' ', timestamp(csv)] }

  if (path === '/stations') {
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
        search: { term, region },
        navigation: [link(t('地域から探す', 'Browse by region'), href('/regions'))],
        facts: [
          { label: regionLabel, value: area[lang] },
          ...(term ? [{ label: t('検索語', 'Search term'), value: term }] : []),
          { label: t('観測所数', 'Station count'), value: String(stations.length) },
          { label: t('出典', 'Source'), value: stationMaster },
        ],
      },
      sections: [
        {
          heading: t('該当する観測所', 'Matching stations'),
          paragraphs: stations.length === 0 ? [t('この条件に該当する観測所はありません。', 'No stations match this query.')] : [],
          table: { headers: [stationLabel, t('都道府県', 'Prefecture'), elevation], rows: stations.map(s => [stationCell(s), regionLink(s), s.elevation + ' m']) },
        },
      ],
    }
  }
  const stationRoute = /^\/stations\/(\d{5})(?:\/(hourly|daily))?$/.exec(path)
  if (stationRoute) {
    const [, id, interval] = stationRoute
    const stationPath = '/stations/' + id
    const stationTab = (label: string, target: string) => ({
      ...link(label, href(target) + (path === target ? url.search : '')), current: path === target,
    })
    const navigation = [
      stationTab(t('最新', 'Latest'), stationPath),
      stationTab(t('1時間ごと', 'Hourly'), stationPath + '/hourly'),
      stationTab(t('日ごと', 'Daily'), stationPath + '/daily'),
    ]
    const stationFacts = (s: Station) => [
      { label: t('観測所番号', 'Station number'), value: s.id },
      { label: t('都道府県', 'Prefecture'), value: regionLink(s) },
    ]
    const availablePeriod = (from: string | null, to: string | null): Cell => {
      if (!from || !to) return t('期間内に保存された観測値はありません。', 'No observations stored in this window.')
      return from === to ? timestamp(from) : { kind: 'parts', parts: [timestamp(from), ' – ', timestamp(to)] }
    }
    if (interval === 'daily') {
      const days = integer(query, 'days', dailyHistoryDefaultDays, dailyHistoryLimitDays)
      const result = await data.dailyHistory(id, days)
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
            controls: [7, 14, 30].map(d => ({ ...link(d + t('日間', ' days'), href(path) + '?days=' + d), current: d === days })),
            table: { presentation: 'daily', headers: [t('対象日（JST）', 'Date (JST)'), t('日最深積雪', 'Maximum snow depth'),
              t('24時間降雪量の日最大値', 'Maximum 24-hour snowfall'), readTime, published],
            rows: result.observations.toReversed().map((o, i) => [timestamp(o.date), annotatedMetric(o.snowDepthMax, i === 0),
              annotatedMetric(o.snowfall24hMax, i === 0), timestamp(o.fetchedAt), timestamp(o.publishedAt)]) } },
          location(s),
        ],
      }
    }
    if (interval === 'hourly') {
      const hours = integer(query, 'hours', 72, historyLimitHours)
      const result = await data.history(id, hours)
      if (!result) return null
      const s = result.station
      return {
        title: name(s) + t('の積雪と降雪量（1時間ごと）', ' hourly snow depth and snowfall'),
        description: t('各時刻の積雪深と、その時刻までの1時間・24時間に降った雪の量です。', 'Snow depth at each hour, alongside snowfall in the preceding hour and 24 hours.'),
        dataset: {
          ...schema(['Snow depth', 'Official 1-hour snowfall', 'Official 24-hour snowfall'], s, coverage(result.availableFrom, result.availableTo)),
          isBasedOn: hourlySources,
        },
        dataView: { navigation, facts: [
          ...stationFacts(s),
          { label: t('表示期間', 'Requested window'), value: hours + t('時間', hours === 1 ? ' hour' : ' hours') },
          { label: t('取得済みの期間', 'Available observations'), value: availablePeriod(result.availableFrom, result.availableTo) },
        ] },
        sections: [
          { heading: t('時間ごとの観測値', 'Hourly observations'),
            controls: [24, 72, 168, 336].map(h => ({
              ...link(h === 24 ? t('24時間', '24 hours') : h / 24 + t('日間', ' days'), href(path) + '?hours=' + h), current: h === hours,
            })),
            table: {
              presentation: 'hourly',
              headers: [refTime, depth, hourlySnowfall, snowfall, readTime, published],
              rows: result.observations.toReversed().map((o, i) => [timestamp(o.observedAt), annotatedMetric(o.snowDepth, i === 0),
                annotatedMetric(o.snowfall1h, i === 0), annotatedMetric(o.snowfall24h, i === 0),
                updateTimes(o.snowfall1h.fetchedAt, o.fetchedAt), updateTimes(o.snowfall1h.publishedAt, o.publishedAt)]),
            },
          }, location(s),
        ],
      }
    }
    const result = await data.latest(id)
    if (!result) return null
    const { station: s, observation: obs, seasonSnowfall } = result
    const metricRow = (label: string, m: Metric, observedAt: string | null): Cell[] => [
      label, { kind: 'reading', value: value(m) }, timestamp(observedAt), quality(m), status(m), m.sourceUrl ? link(metricSource(m), m.sourceUrl) : '—',
    ]
    const endpoint = ({ observedAt, snowDepth }: Pick<Observation, 'observedAt' | 'snowDepth'>): Cell => {
      const reading = snowDepth.state === 'observed' || snowDepth.state === 'no_phenomenon' ? value(snowDepth) : status(snowDepth)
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
      title: name(s) + t('の最新積雪データ', ' snow observations'),
      description: s.address,
      dataset: {
        ...schema(['Snow depth', 'Official 1-hour snowfall', 'Official 24-hour snowfall', 'Season snowfall total', 'Snow depth change'], s),
        isBasedOn: hourlySources,
      },
      dataView: { navigation, facts: [
        ...stationFacts(s),
        { label: refTime, value: updateTimes(obs.snowfall1h.observedAt, obs.observedAt) },
      ] },
      sections: [
        { heading: t('積雪深と降雪量', 'Snow depth and snowfall'), table: {
          presentation: 'latest',
          headers: [t('指標', 'Metric'), t('値', 'Value'), refTime, t('品質', 'Quality'), t('鮮度', 'Freshness'), t('出典', 'Source')],
          rows: [metricRow(depth, obs.snowDepth, obs.observedAt),
            metricRow(hourlySnowfall, obs.snowfall1h, obs.snowfall1h.observedAt),
            metricRow(snowfall, obs.snowfall24h, obs.observedAt)],
        } },
        { heading: t('シーズン累積降雪量', 'Season snowfall total'),
          ...(seasonSnowfall ? { table: {
            headers: [t('起算日（JST）', 'Start date (JST)'), t('集計終了日（JST）', 'Through (JST)'),
              t('気象庁の累積値', 'JMA total'), readTime, published],
            rows: [[timestamp(seasonSnowfall.startDate), timestamp(seasonSnowfall.endDate), metric(seasonSnowfall, 'visible'),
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
          headers: [t('指標', 'Metric'), refTime, readTime, published],
          rows: [
            [hourlySnowfall, timestamp(obs.snowfall1h.observedAt), timestamp(obs.snowfall1h.fetchedAt), timestamp(obs.snowfall1h.publishedAt)],
            [csvMetrics, timestamp(obs.observedAt), timestamp(obs.fetchedAt), timestamp(obs.publishedAt)],
          ],
        } }, { ...location(s), links: [link(t('地域の24時間降雪量ランキング', 'Regional 24-hour snowfall ranking'), href(regionRanking(s.prefectureId)))] },
      ],
    }
  }
  if (path === '/regions') {
    const regions = await data.regions()
    return {
      title: t('地域別の積雪観測', 'Snow observations by region'),
      description: t('地方ごとの観測所数は、都道府県別の観測所数の合計です。', 'Each regional count is the sum of its prefectural station counts.'),
      dataset: { isBasedOn: masterSource },
      dataView: { schemaType: 'CollectionPage', facts: [
        { label: t('掲載地域数', 'Areas listed'), value: String(regions.length) },
        { label: t('出典', 'Source'), value: stationMaster },
      ] },
      sections: [{ heading: t('地方・都道府県', 'Regions and prefectures'), table: {
        headers: [t('地域', 'Region'), t('観測所数', 'Stations'), t('ランキング', 'Ranking')],
        rows: regions.map(r => [link(r.name, href('/regions/' + r.id)), String(r.count), link(t('24時間降雪量', '24-hour snowfall'), href(regionRanking(r.id)))]),
      } }],
    }
  }
  const regionRoute = /^\/regions\/([a-z][a-z0-9-]*)$/.exec(path)
  if (regionRoute) {
    const result = await data.region(regionRoute[1])
    if (!result) return null
    return {
      title: result.name + t('の積雪観測', ' snow observations'),
      description: t('積雪深と公式24時間降雪量の観測時刻をそろえています。', 'Snow depth and official 24-hour snowfall share one observation time.'),
      dataset: schema(['Snow depth', 'Official 24-hour snowfall'], result.name, result.observedAt),
      dataView: {
        facts: [
          { label: t('観測所数', 'Stations'), value: String(result.stations.length) },
          { label: refTime, value: timestamp(result.observedAt) },
        ],
        navigation: [
          { ...link(t('観測所別', 'By station'), href(path)), current: true },
          link(t('降雪量順', 'By snowfall'), href(regionRanking(regionRoute[1]))),
        ],
      },
      sections: [{
        heading: t('地域内の観測所', 'Stations in this area'),
        table: { headers: [stationLabel, depth, snowfall, published], rows: result.stations.map(({ station, observation }) => [stationCell(station), metric(observation.snowDepth), metric(observation.snowfall24h), timestamp(observation.publishedAt)]) },
      }],
    }
  }
  const regionalRanking = /^\/regions\/([a-z][a-z0-9-]*)\/rankings\/snowfall\/24h$/.exec(path)
  const overview = path === '/rankings'
  if (overview || path === rankingPath || regionalRanking) {
    const limit = overview ? rankingOverviewLimit : integer(query, 'limit', 20, 100)
    const region = overview ? undefined : regionalRanking?.[1] ?? query.get('region') ?? undefined
    const area = resolveRegionFilter(region)
    if (!area || (regionalRanking && !area.id)) return null
    const [result, regions] = await Promise.all([
      data.rankings({ region: area.id, limit }),
      overview ? data.regions() : [],
    ])
    const resultPath = area.id ? regionRanking(area.id) : rankingPath
    const chooseArea = link(t('地域を選ぶ', 'Choose an area'), href('/rankings') + '#areas')
    const description = t('気象庁の同じ観測時刻の値を比較します。降雪量が同じ地点は同順位です。',
      'Ranked by snowfall at the same JMA observation time. Equal totals share a rank.')
    const observed = { label: refTime, value: timestamp(result.observedAt) }
    const ranked: Section = {
      heading: overview ? t('全国の上位' + limit + '地点', 'Top ' + limit + ' stations in Japan') : t('順位と観測値', 'Ranked observations'),
      paragraphs: [
        t('対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。', result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.'),
        ...(result.rows.length ? [] : [t('この時刻に順位付けできる降雪量はありません。', 'There are no eligible snowfall readings at this reference time.')]),
      ],
      table: {
        presentation: 'ranking', rowHeader: 1,
        headers: [t('順位', 'Rank'), stationLabel, snowfall, t('都道府県', 'Prefecture'), published],
        rows: result.rows.map(({ rank, station, observation }) => [
          String(rank), stationCell(station), annotatedMetric(observation.snowfall24h, true), regionLink(station), timestamp(observation.publishedAt),
        ]),
      },
    }
    if (overview) {
      const active = new Map(regions.map(r => [r.id, r.name]))
      const groups = new Map<string, Cell[]>()
      for (const prefecture of prefectures.values()) {
        const { id, regionId } = prefecture
        if (!active.has(regionId)) continue
        const parts = groups.get(regionId) ?? []
        if (id !== regionId && active.has(id)) {
          if (parts.length) parts.push(' · ')
          parts.push(link(prefecture[lang], href(regionRanking(id))))
        }
        groups.set(regionId, parts)
      }
      const rows = Array.from(groups, ([id, parts]): Cell[] => [
        link(active.get(id)!, href(regionRanking(id))), parts.length ? { kind: 'parts', parts } : '—',
      ])
      return {
        title: t('24時間降雪量ランキング', '24-hour snowfall rankings'), description,
        dataset: { isBasedOn: [jma, masterSource] },
        dataView: { schemaType: 'CollectionPage', facts: [observed], navigation: [chooseArea] },
        sections: [
          { ...ranked, links: [link(t('全国ランキングを見る', 'View the national ranking'), href(rankingPath))] },
          {
            id: 'areas', heading: t('地方・都道府県別のランキング', 'Rankings by region and prefecture'),
            ...(rows.length ? { table: { headers: [t('地方', 'Region'), t('都道府県', 'Prefecture')], rows } }
              : { paragraphs: [t('掲載できる地域はありません。', 'There are no areas with active stations.')] }),
          },
        ],
      }
    }
    return {
      title: area[lang] + t('の24時間降雪量ランキング', ' 24-hour snowfall ranking'), description,
      dataset: schema(['Official 24-hour snowfall'], area[lang], result.observedAt),
      dataView: {
        facts: [
          observed,
          { label: t('表示地点数', 'Stations shown'), value: t(result.rows.length + '地点（上限' + limit + '件）', result.rows.length + ' (limit ' + limit + ')') },
        ],
        navigation: [
          ...(area.id ? [
            link(t('観測所別', 'By station'), href('/regions/' + area.id)),
            { ...link(t('降雪量順', 'By snowfall'), href(resultPath) + url.search), current: true },
          ] : []),
          chooseArea,
        ],
      },
      sections: [{
        ...ranked, controls: [...new Set([20, limit, 100])].sort((a, b) => a - b).map(n => ({
          ...link(t(n + '件', String(n)), href(resultPath) + (n === 20 ? '' : '?limit=' + n)), current: n === limit,
        })),
      }],
    }
  }
  return null
}
