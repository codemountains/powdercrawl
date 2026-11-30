import { dailyHistoryDefaultDays, dailyHistoryLimitDays, type Metric, type Observation, type SnowData, type Station } from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time'
import { jma } from '@powdercrawl/snow-data/jma/source'
import { masterSource } from '@powdercrawl/snow-data/stations/master'
import { areaByName } from '@powdercrawl/snow-data/stations/regions'
import { link, localPath, rankingPath, regionRanking, type Cell, type Locale, type Page, type Quantity, type Section } from './model'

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
  const stationLink = (s: Station) => link(name(s) + ' (' + s.id + ')', s.url)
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
  const quality = (m: Metric) => {
    if (m.quality === null) return '—'
    const amedas = 'qualitySystem' in m && m.qualitySystem === 'amedas_aqc'
    const label = (amedas ? amedasQualityLabels : qualityLabels)[m.quality]
    return (amedas ? 'AQC ' : '') + m.quality + (label ? ' (' + tr(label) + ')' : '')
  }
  const metricSource = (m: Metric) => 'qualitySystem' in m && m.qualitySystem === 'amedas_aqc'
    ? t('気象庁アメダス', 'JMA AMeDAS') : t('気象庁CSV', 'JMA CSV')
  const metric = (m: Metric): Cell => ({
    kind: 'reading', value: value(m), freshness: m.value !== null || m.state === 'no_phenomenon' ? status(m) : undefined,
    quality: m.quality === null ? undefined : quality(m),
    source: m.sourceUrl ? link(metricSource(m), m.sourceUrl) : undefined,
  })
  const location = (s: Station): Section => ({
    heading: t('観測地点', 'Observation site'),
    table: {
      headers: [stationLabel, t('所在地', 'Address'), t('都道府県', 'Prefecture'), t('緯度・経度', 'Latitude, longitude'), elevation],
      rows: [[stationLink(s), s.address, regionLink(s), s.latitude.toFixed(5) + ', ' + s.longitude.toFixed(5), s.elevation + ' m']],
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
      description: t('観測所名、番号、地域名や所在地から日本の積雪観測所を探せます。', 'Find snow stations across Japan by station name, number, region or Japanese address.'),
      dataset: { isBasedOn: masterSource },
      dataView: {
        schemaType: 'CollectionPage',
        facts: [
          { label: regionLabel, value: area[lang] },
          ...(term ? [{ label: t('検索語', 'Search term'), value: term }] : []),
          { label: t('観測所数', 'Station count'), value: String(stations.length) },
          { label: t('出典', 'Source'), value: stationMaster },
        ],
      },
      sections: [
        { search: term, searchRegion: region, links: [link(t('地域から探す', 'Browse by region'), href('/regions'))] },
        {
          heading: t('該当する観測所', 'Matching stations'),
          paragraphs: stations.length === 0 ? [t('この条件に該当する観測所はありません。', 'No stations match this query.')] : [],
          table: { headers: [stationLabel, t('都道府県', 'Prefecture'), elevation], rows: stations.map(s => [stationLink(s), regionLink(s), s.elevation + ' m']) },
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
      stationTab(t('毎時履歴', 'Hourly history'), stationPath + '/hourly'),
      stationTab(t('日別履歴', 'Daily history'), stationPath + '/daily'),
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
        title: name(s) + t('の日別積雪履歴', ' daily snow history'),
        description: t('日本時間の暦日ごとに、日最深積雪と、その日に記録した24時間降雪量の最大値を確認できます。',
          'Daily maximum snow depth and the highest rolling 24-hour snowfall recorded on each completed day in Japan.'),
        dataset: schema(['Daily maximum snow depth', 'Daily maximum of rolling 24-hour snowfall'], s, coverage(result.availableFrom, result.availableTo)),
        dataView: { heading: { subject: name(s), label: t('日別積雪履歴', 'Daily snow history') }, navigation, facts: [
          ...stationFacts(s),
          { label: t('表示期間', 'Requested window'), value: days + t('日間', days === 1 ? ' day' : ' days') },
          { label: t('取得済みの期間（JST）', 'Available dates (JST)'), value: availablePeriod(result.availableFrom, result.availableTo) },
        ] },
        sections: [
          { heading: t('日別観測値', 'Daily observations'),
            controls: [7, 14, 30].map(d => ({ ...link(d + t('日間', ' days'), href(path) + '?days=' + d), current: d === days })),
            paragraphs: [t('24時間降雪量の日最大値は、その日を終点とする各24時間のうち、最も多かった降雪量です。集計区間には前日の一部を含むことがあります。',
              'Each snowfall value is the largest rolling 24-hour total ending on that day. Its measurement window can include part of the previous day.')],
            table: { headers: [t('対象日（JST）', 'Date (JST)'), t('日最深積雪', 'Maximum snow depth'),
              t('24時間降雪量の日最大値', 'Maximum 24-hour snowfall'), readTime, published],
            rows: result.observations.map(o => [timestamp(o.date), metric(o.snowDepthMax), metric(o.snowfall24hMax), timestamp(o.fetchedAt), timestamp(o.publishedAt)]) } },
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
        title: name(s) + t('の毎時積雪履歴', ' hourly snow history'),
        description: t('各正時の積雪深と、その時刻までの公式1時間・24時間降雪量を掲載しています。', 'Snow depth and official 1-hour and 24-hour snowfall totals ending at each observation time.'),
        dataset: {
          ...schema(['Snow depth', 'Official 1-hour snowfall', 'Official 24-hour snowfall'], s, coverage(result.availableFrom, result.availableTo)),
          isBasedOn: hourlySources,
        },
        dataView: { heading: { subject: name(s), label: t('毎時積雪履歴', 'Hourly snow history') }, navigation, facts: [
          ...stationFacts(s),
          { label: t('表示期間', 'Requested window'), value: hours + t('時間', hours === 1 ? ' hour' : ' hours') },
          { label: t('取得済みの期間', 'Available observations'), value: availablePeriod(result.availableFrom, result.availableTo) },
        ] },
        sections: [
          { heading: t('毎時観測値', 'Hourly observations'),
            controls: [24, 72, 168, 336].map(h => ({ ...link(h + t('時間', ' hours'), href(path) + '?hours=' + h), current: h === hours })),
            table: {
              headers: [refTime, depth, hourlySnowfall, snowfall, readTime, published],
              rows: result.observations.map(o => [timestamp(o.observedAt), metric(o.snowDepth), metric(o.snowfall1h), metric(o.snowfall24h),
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
      description: t(s.address + 'にある気象庁観測所の積雪深と降雪量です。', 'Snow depth and snowfall at the JMA station in ' + s.address + '.'),
      dataset: {
        ...schema(['Snow depth', 'Official 1-hour snowfall', 'Official 24-hour snowfall', 'Season snowfall total', 'Snow depth change'], s),
        isBasedOn: hourlySources,
      },
      dataView: { heading: { subject: name(s), label: t('最新の積雪データ', 'Latest snow observations') }, navigation, facts: [
        ...stationFacts(s),
        { label: refTime, value: updateTimes(obs.snowfall1h.observedAt, obs.observedAt) },
      ] },
      sections: [
        { heading: t('最新の観測値', 'Latest observations'), table: {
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
            rows: [[timestamp(seasonSnowfall.startDate), timestamp(seasonSnowfall.endDate), metric(seasonSnowfall),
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
      description: t('地方・都道府県から、その地域の積雪深と降雪量を確認できます。', 'Browse regions and prefectures for local snow depth and snowfall.'),
      dataset: { isBasedOn: masterSource },
      dataView: { schemaType: 'CollectionPage', facts: [
        { label: regionLabel, value: t('全国', 'Japan') },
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
      description: t('地域内の積雪深と公式24時間降雪量を、同じ基準時刻で表示します。', 'Snow depth and official 24-hour snowfall at the same reference time across this area.'),
      dataset: schema(['Snow depth', 'Official 24-hour snowfall'], result.name, result.observedAt),
      dataView: {
        heading: { subject: result.name, label: t('地域の積雪観測', 'Regional snow observations') },
        facts: [
          { label: regionLabel, value: result.name },
          { label: t('観測所数', 'Stations'), value: String(result.stations.length) },
          { label: refTime, value: timestamp(result.observedAt) },
        ],
        navigation: [
          { ...link(t('観測所別の最新値', 'Latest by station'), href(path)), current: true },
          link(t('24時間降雪量ランキング', '24-hour snowfall ranking'), href(regionRanking(regionRoute[1]))),
        ],
      },
      sections: [{
        heading: t('地域内の観測所', 'Stations in this area'),
        table: { headers: [stationLabel, depth, snowfall, published], rows: result.stations.map(({ station, observation }) => [stationLink(station), metric(observation.snowDepth), metric(observation.snowfall24h), timestamp(observation.publishedAt)]) },
      }],
    }
  }
  const regionalRanking = /^\/regions\/([a-z][a-z0-9-]*)\/rankings\/snowfall\/24h$/.exec(path)
  if (path === rankingPath || regionalRanking) {
    const limit = integer(query, 'limit', 20, 100)
    const region = regionalRanking?.[1] ?? query.get('region') ?? undefined
    const area = resolveRegionFilter(region)
    if (!area || (regionalRanking && !area.id)) return null
    const result = await data.rankings({ region: area.id, limit })
    const name = area[lang]
    const path = area.id ? regionRanking(area.id) : rankingPath
    return {
      title: name + t('の24時間降雪量ランキング', ' 24-hour snowfall ranking'),
      description: t('気象庁の公式24時間降雪量を同じ観測時刻で比較します。同じ降雪量は同順位です。', 'Stations ordered by official JMA 24-hour snowfall at one observation time. Equal totals share a rank.'),
      dataset: schema(['Official 24-hour snowfall'], name, result.observedAt),
      dataView: {
        heading: { subject: name, label: t('24時間降雪量ランキング', '24-hour snowfall ranking') },
        facts: [
          { label: regionLabel, value: name },
          { label: refTime, value: timestamp(result.observedAt) },
          { label: t('表示上限', 'Result limit'), value: String(limit) },
          { label: t('表示地点数', 'Stations shown'), value: String(result.rows.length) },
        ],
        navigation: [
          ...(area.id ? [link(t('観測所別の最新値', 'Latest by station'), href('/regions/' + area.id))] : []),
          { ...link(t('24時間降雪量ランキング', '24-hour snowfall ranking'), href(path) + url.search), current: true },
          link(t('地域を選ぶ', 'Choose a region'), href('/regions')),
        ],
      },
      sections: [{
        heading: t('順位と観測値', 'Ranked observations'),
        paragraphs: [
          t('対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。', result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.'),
          ...(result.rows.length ? [] : [t('この時刻に順位付けできる降雪量はありません。', 'There are no eligible snowfall readings at this reference time.')]),
        ],
        controls: [
          { ...link(t('上位20件', 'Top 20'), href(path)), current: limit === 20 },
          { ...link(t('上位100件', 'Top 100'), href(path) + '?limit=100'), current: limit === 100 },
        ],
        table: {
          rowHeader: 1, headers: [t('順位', 'Rank'), stationLabel, snowfall, t('都道府県', 'Prefecture'), published],
          rows: result.rows.map(({ rank, station, observation }) => [
            String(rank), stationLink(station), metric(observation.snowfall24h), regionLink(station), timestamp(observation.publishedAt),
          ]),
        },
      }],
    }
  }
  return null
}
