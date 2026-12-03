import {
  dailyHistoryDayChoices, dailyHistoryDefaultDays, dailyHistoryLimitDays, defaultHistoryHours, defaultResultLimit, defaultSnowfallHours,
  hasReading, historyHourChoices, maxResultLimit, resultLimitChoices, snowfallHours,
  type Metric, type Observation, type SnowData, type Station,
} from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { comparisonCutoff, comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time'
import { jma } from '@powdercrawl/snow-data/jma/source'
import { masterSource } from '@powdercrawl/snow-data/stations/master'
import { areaByName, orderedRegionLists, prefectures } from '@powdercrawl/snow-data/stations/regions'
import { dataFormat, coverage, qualityLabels, schema, timestamp, type MetricKind } from './data-format'
import { queryPage } from './query-pages'
import { link, rankingOverviewLimit, rankingPath, regionRanking, matchSnowfallRanking, snowfallRankingPath, type Cell, type Locale, type Page, type Section } from './model'

const hourlySources = [jma, 'https://www.jma.go.jp/bosai/amedas/']

function integer(params: URLSearchParams, name: string, defaultValue: number, max: number) {
  const input = params.get(name)
  if (input === null) return defaultValue
  const value = Number(input)
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError(name)
  return value
}

export async function dataPage(data: SnowData, path: string, url: URL, lang: Locale): Promise<Page | null> {
  const { t, tr, href, name, stationCell, observedTime, reportingDate, value, quality, metricSource, metric, annotatedMetric } = dataFormat(lang)
  const regionLink = (s: Station) => link(areaByName(s.prefectureId)?.[lang] ?? s.prefecture, href('/regions/' + s.prefectureId))
  const stationLabel = t('観測所（番号）', 'Station (number)')
  const depth = t('積雪深', 'Snow depth')
  const periodSnowfall = (hours: number) => t(hours + '時間降雪量', hours + '-hour snowfall')
  const hourlySnowfall = periodSnowfall(1)
  const snowfall = periodSnowfall(24)
  const published = t('公開時刻', 'Published')
  const readTime = t('取得時刻', 'Fetched')
  const refTime = t('観測時刻', 'Observed')
  const regionLabel = t('対象地域', 'Area')
  const stationMaster = link(t('気象庁の観測所一覧', 'JMA station directory'), masterSource)
  const elevation = t('標高', 'Elevation')
  const query = url.searchParams
  const location = (s: Station): Section => ({
    heading: t('観測地点', 'Observation site'),
    table: {
      headers: [stationLabel, t('所在地', 'Address'), t('都道府県', 'Prefecture'), t('緯度・経度', 'Latitude, longitude'), elevation],
      rows: [[stationCell(s), s.address, regionLink(s), s.latitude.toFixed(5) + ', ' + s.longitude.toFixed(5), s.elevation + ' m']],
    },
  })
  const csvMetrics = path.endsWith('/hourly')
    ? t('積雪深・24時間降雪量', 'Depth and 24-hour snowfall')
    : t('積雪深・3〜72時間の降雪量', 'Depth and 3–72-hour snowfall')
  const updateTimes = (hourly: string | null, csv: string | null): Cell =>
    hourly === csv ? timestamp(csv) : { kind: 'parts', parts: [
      t('1時間降雪量 ', '1-hour snowfall '), timestamp(hourly), ' / ', csvMetrics + ' ', timestamp(csv),
    ] }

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
        navigation: [link(t('地域から探す', 'Browse by region'), href('/regions'))],
        facts: [
          { label: regionLabel, value: area[lang] },
          ...(term ? [{ label: t('検索語', 'Search term'), value: term }] : []),
          { label: t('観測所数', 'Station count'), value: String(stations.length) },
          { label: t('データソース', 'Source'), value: stationMaster },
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
      stationTab(t('期間統計', 'Statistics'), stationPath + '/statistics'),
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
            controls: dailyHistoryDayChoices.map(d => ({ ...link(d + t('日間', ' days'), href(path) + '?days=' + d), current: d === days })),
            table: { presentation: 'daily', headers: [t('対象日（JST）', 'Date (JST)'), t('日最深積雪', 'Maximum snow depth'),
              t('24時間降雪量の日最大値', 'Maximum 24-hour snowfall'), readTime, published],
            rows: result.observations.toReversed().map(o => [reportingDate(o.date), annotatedMetric(o.snowDepthMax, 'snowDepth'),
              annotatedMetric(o.snowfall24hMax, 'snowfall'), timestamp(o.fetchedAt), timestamp(o.publishedAt)]) } },
          location(s),
        ],
      }
    }
    if (interval === 'hourly') {
      const hours = integer(query, 'hours', defaultHistoryHours, historyLimitHours)
      const result = await data.history(id, hours)
      if (!result) return null
      const s = result.station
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
              ...link(h === 24 ? t('24時間', '24 hours') : h / 24 + t('日間', ' days'), href(path) + '?hours=' + h), current: h === hours,
            })),
            table: {
              presentation: 'hourly',
              headers: [refTime, depth, hourlySnowfall, snowfall, readTime, published],
              rows: result.observations.toReversed().map(o => [
                observedTime(o.observedAt),
                annotatedMetric(o.snowDepth, 'snowDepth'),
                annotatedMetric(o.snowfall1h, 'snowfall'), annotatedMetric(o.snowfall24h, 'snowfall'),
                updateTimes(o.snowfall1h.fetchedAt, o.fetchedAt), updateTimes(o.snowfall1h.publishedAt, o.publishedAt)]),
            },
          }, location(s),
        ],
      }
    }
    const result = await data.latest(id)
    if (!result) return null
    const { station: s, observation: obs, seasonSnowfall } = result
    const stationName = name(s)
    const { prefecture } = s
    const summaryReading = (m: Metric, kind: MetricKind): Cell => ({
      kind: 'reading', value: value(m, kind),
      quality: hasReading(m) && m.quality !== null && m.quality !== 8 ? quality(m) : undefined,
    })
    const time = observedTime(obs.observedAt)
    const summaryTime: Cell = obs.observedAt && Date.parse(obs.observedAt) < comparisonCutoff(data.now)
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
          headers: [t('指標', 'Metric'), t('値', 'Value'), refTime, t('品質', 'Quality'), t('データソース', 'Source')],
          rows: [metricRow(depth, obs.snowDepth, 'snowDepth', obs.observedAt),
            metricRow(hourlySnowfall, obs.snowfall1h, 'snowfall', obs.snowfall1h.observedAt),
            metricRow(snowfall, obs.snowfall24h, 'snowfall', obs.observedAt)],
        } },
        { heading: t('期間別の降雪量', 'Snowfall by period'), table: {
          headers: [t('集計期間', 'Period'), t('値', 'Value'), refTime, t('品質', 'Quality'), t('データソース', 'Source')],
          rows: obs.snowfallPeriods.map(reading => metricRow(periodSnowfall(reading.hours), reading, 'snowfall', obs.observedAt)),
        } },
        { heading: t('シーズン累積降雪量', 'Season snowfall total'),
          ...(seasonSnowfall ? { table: {
            headers: [t('起算日（JST）', 'Start date (JST)'), t('集計終了日（JST）', 'Through (JST)'),
              t('気象庁の累積値', 'JMA total'), readTime, published],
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
    const { regions, prefectures } = orderedRegionLists(await data.regions())
    const areaSection = (heading: string, nameColumn: string, areas: typeof regions): Section => ({
      heading,
      table: {
        headers: [nameColumn, t('観測所数', 'Stations'), t('ランキング', 'Ranking')],
        rows: areas.map(area => [
          link(area.name, href('/regions/' + area.id)), String(area.count),
          link(t('24時間降雪量', '24-hour snowfall'), href(regionRanking(area.id))),
        ]),
      },
    })
    return {
      title: t('地域別の積雪観測', 'Snow observations by region'),
      description: t('地方ごとの観測所数は、都道府県別の観測所数の合計です。', 'Each regional count is the sum of its prefectural station counts.'),
      dataset: { isBasedOn: masterSource },
      dataView: { schemaType: 'CollectionPage', facts: [
        { label: t('掲載地方数', 'Regions listed'), value: String(regions.length) },
        { label: t('掲載都道府県数', 'Prefectures listed'), value: String(prefectures.length) },
        { label: t('データソース', 'Source'), value: stationMaster },
      ] },
      sections: [
        areaSection(t('地方', 'Regions'), t('地方名', 'Region'), regions),
        areaSection(t('都道府県', 'Prefectures'), t('都道府県名', 'Prefecture'), prefectures),
      ],
    }
  }
  const regionRoute = /^\/regions\/([a-z][a-z0-9-]*)$/.exec(path)
  if (regionRoute) {
    const result = await data.region(regionRoute[1])
    if (!result) return null
    return {
      title: result.name + t('の積雪観測', ' snow observations'),
      description: t('積雪深と24時間降雪量の観測時刻をそろえています。', 'Snow depth and 24-hour snowfall share one observation time.'),
      dataset: schema(['Snow depth', '24-hour snowfall'], result.name, result.observedAt),
      dataView: {
        facts: [
          { label: t('観測所数', 'Stations'), value: String(result.stations.length) },
          { label: refTime, value: observedTime(result.observedAt) },
        ],
        navigation: [
          { ...link(t('観測所別', 'By station'), href(path)), current: true },
          link(t('降雪量順', 'By snowfall'), href(regionRanking(regionRoute[1]))),
        ],
      },
      sections: [{
        heading: t('地域内の観測所', 'Stations in this area'),
        table: { headers: [stationLabel, depth, snowfall, published], rows: result.stations.map(({ station, observation }) => [
          stationCell(station), metric(observation.snowDepth, 'snowDepth'), metric(observation.snowfall24h, 'snowfall'), timestamp(observation.publishedAt),
        ]) },
      }],
    }
  }
  const ranking = matchSnowfallRanking(path)
  const overview = path === '/rankings'
  if (overview || ranking) {
    const limit = overview ? rankingOverviewLimit : integer(query, 'limit', defaultResultLimit, maxResultLimit)
    const region = overview ? undefined : ranking?.region ?? query.get('region') ?? undefined
    const hours = ranking?.hours ?? defaultSnowfallHours
    const area = resolveRegionFilter(region)
    if (!area || (ranking?.region && !area.id)) return null
    const [result, regions] = await Promise.all([
      data.rankings({ region: area.id, hours, limit }),
      overview ? data.regions() : [],
    ])
    const resultPath = snowfallRankingPath(hours, area.id)
    const chooseArea = link(t('地域を選ぶ', 'Choose an area'), href('/rankings') + '#areas')
    const description = t('気象庁の同じ観測時刻の値を比較します。降雪量が同じ地点は同順位です。',
      'Ranked by snowfall at the same JMA observation time. Equal totals share a rank.')
    const observed = { label: refTime, value: observedTime(result.observedAt) }
    const ranked: Section = {
      heading: overview ? t('全国の上位' + limit + '地点', 'Top ' + limit + ' stations in Japan') : t('順位と観測値', 'Ranked observations'),
      paragraphs: [
        t('対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。', result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.'),
        ...(result.rows.length ? [] : [t('この時刻に順位付けできる降雪量はありません。', 'There are no eligible snowfall readings at this reference time.')]),
      ],
      table: {
        presentation: 'ranking', periodHours: hours, rowHeader: 1,
        headers: [t('順位', 'Rank'), stationLabel, periodSnowfall(hours), t('都道府県', 'Prefecture'), published],
        rows: result.rows.map(({ rank, station, observation, reading }) => [
          String(rank), stationCell(station), annotatedMetric(reading, 'snowfall'), regionLink(station), timestamp(observation.publishedAt),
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
      title: area[lang] + t('の' + hours + '時間降雪量ランキング', ' ' + hours + '-hour snowfall ranking'), description,
      dataset: schema([hours + '-hour snowfall'], area[lang], result.observedAt),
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
          ...snowfallHours.map(period => ({
            ...link(t(period + '時間', period + 'h'), href(snowfallRankingPath(period, area.id)) + (limit === defaultResultLimit ? '' : '?limit=' + limit)),
            current: period === hours,
          })),
        ],
      },
      sections: [{
        ...ranked, controls: [...new Set([...resultLimitChoices, limit])].sort((a, b) => a - b).map(n => ({
          ...link(t(n + '件', String(n)), href(resultPath) + (n === defaultResultLimit ? '' : '?limit=' + n)), current: n === limit,
        })),
      }],
    }
  }
  return queryPage(data, path, url, lang)
}
