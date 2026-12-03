import {
  defaultNearbyRadiusKm, defaultResultLimit, defaultSnowfallHours, historyHourChoices, snowfallHours, type SnowData,
} from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { dataFormat, coverage, schema, timestamp } from './data-format'
import { link, type Cell, type Locale, type Page, type Section } from './model'

function numeric(params: URLSearchParams, key: string) {
  const raw = params.get(key)
  if (raw === null) return undefined
  const value = Number(raw)
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value)) throw new RangeError(key)
  return value
}

function period(params: URLSearchParams) {
  const raw = numeric(params, 'period_hours') ?? defaultSnowfallHours
  const hours = snowfallHours.find(hours => hours === raw)
  if (!hours) throw new RangeError('period_hours')
  return hours
}

export async function queryPage(data: SnowData, path: string, url: URL, lang: Locale): Promise<Page | null> {
  const q = url.searchParams
  const { t, href, name, stationCell, observedTime, metric } = dataFormat(lang)
  const stationLabel = t('観測所（番号）', 'Station (number)')
  const elevation = t('標高', 'Elevation')
  const depth = t('積雪深', 'Snow depth')
  const observed = t('観測時刻', 'Observed')
  const sourceLabel = t('データソース', 'Source')
  if (path === '/stations/nearby') {
    const latitude = numeric(q, 'latitude')
    const longitude = numeric(q, 'longitude')
    if (latitude === undefined || longitude === undefined) throw new RangeError('latitude / longitude')
    const radiusKm = numeric(q, 'radius_km') ?? defaultNearbyRadiusKm
    const limit = numeric(q, 'limit') ?? defaultResultLimit
    const result = await data.nearby({ latitude, longitude, radiusKm, limit })
    return {
      title: t('周辺の積雪観測所', 'Nearby snow stations'),
      description: t('指定した座標から観測所までの直線距離が短い順に表示します。', 'Stations in order of straight-line distance from the requested coordinates.'),
      dataset: { isBasedOn: result.source },
      dataView: { facts: [
        { label: t('中心の緯度・経度', 'Center latitude, longitude'), value: latitude + ', ' + longitude },
        { label: t('検索半径', 'Radius'), value: radiusKm + ' km' },
        { label: t('表示件数 / 該当件数', 'Shown / matched'), value: result.stations.length + ' / ' + result.total },
        { label: t('表示上限', 'Limit'), value: String(limit) },
        { label: sourceLabel, value: link(t('気象庁の観測所一覧', 'JMA station directory'), result.source) },
      ] },
      sections: [{ heading: t('指定地点に近い観測所', 'Stations near this point'),
        paragraphs: result.total ? [] : [t('半径内に観測所はありません。', 'There are no stations within this radius.')],
        table: { headers: [stationLabel, t('距離', 'Distance'), elevation, t('都道府県', 'Prefecture')], rows: result.stations.map(({ station, distanceKm }) =>
          [stationCell(station), distanceKm + ' km', station.elevation + ' m', station.prefecture]) } }],
    }
  }

  const statistics = /^\/stations\/(\d{5})\/statistics$/.exec(path)
  if (statistics) {
    const result = await data.statistics(statistics[1], numeric(q, 'hours'))
    if (!result) return null
    const { station, hours, start, end, snowDepth } = result
    const amount = (value: number | null): Cell => value === null ? t('算出不可', 'Unavailable') : { kind: 'quantity', unit: 'cm', value }
    return {
      title: name(station) + t('の積雪深の期間統計', ' snow depth statistics'),
      description: t('指定期間の毎時積雪深のうち、気象庁の品質8・5の観測値から最小・最大・平均を計算しています。',
        'Minimum, maximum and mean of hourly snow depth readings with JMA quality 8 or 5 during the requested period.'),
      dataset: schema(['Minimum snow depth', 'Maximum snow depth', 'Mean snow depth'], station, coverage(start, end)),
      dataView: { facts: [
        { label: stationLabel, value: stationCell(station) },
        { label: t('対象の観測時刻', 'Observation hours'), value: { kind: 'parts', parts: [timestamp(start), ' – ', timestamp(end)] } },
        { label: t('集計期間', 'Period'), value: hours + t('時間', ' hours') },
        { label: t('最後の有効な観測', 'Last valid observation'), value: result.lastValidObservedAt
          ? observedTime(result.lastValidObservedAt) : t('有効な観測なし', 'No valid observations') },
        { label: sourceLabel, value: link(t('気象庁', 'JMA'), result.source) },
      ], navigation: [
        link(t('最新', 'Latest'), station.url), link(t('1時間ごと', 'Hourly'), result.historyUrl),
        link(t('日ごと', 'Daily'), station.url + '/daily'), { ...link(t('期間統計', 'Statistics'), result.url), current: true },
      ] },
      sections: [{ heading: t('有効な実測値による集計', 'Statistics from valid readings'),
        controls: historyHourChoices.map(n => ({ ...link(n + t('時間', ' h'), href(path) + '?hours=' + n), current: n === hours })),
        table: { headers: [t('指標', 'Metric'), t('値', 'Value')], rows: [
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

  if (path !== '/stations/compare' && path !== '/observations/search') return null
  const hours = period(q)
  const snowfall = t(hours + '時間降雪量', hours + '-hour snowfall')
  type Rows = Awaited<ReturnType<SnowData['compare']>>['rows']
  const observationTable = (rows: Rows): Section['table'] => ({
    headers: [stationLabel, elevation, depth, snowfall, t('公開時刻', 'Published')],
    rows: rows.map(({ station, observation, snowfall: reading }) => [
      stationCell(station), station.elevation + ' m', metric(observation.snowDepth, 'snowDepth'), metric(reading, 'snowfall'), timestamp(observation.publishedAt),
    ]),
  })

  if (path === '/stations/compare') {
    const ids = q.get('station_ids')?.split(',') ?? []
    const result = await data.compare(ids, hours)
    return {
      title: t('観測所の積雪深・降雪量の比較', 'Compare station snow depth and snowfall'),
      description: t('指定した観測所の積雪深と降雪量を同じ観測時刻で比較します。', 'Compare snow depth and snowfall at the requested stations at the same observation time.'),
      dataset: schema(['Snow depth', hours + '-hour snowfall'], result.rows.map(r => name(r.station)).join(', '), result.observedAt),
      dataView: { facts: [
        { label: t('指定した観測所番号', 'Requested station numbers'), value: ids.join(', ') },
        { label: observed, value: observedTime(result.observedAt) },
        { label: t('降雪量の集計期間', 'Snowfall period'), value: hours + t('時間', ' hours') },
        { label: sourceLabel, value: link(t('気象庁', 'JMA'), result.source) },
      ] },
      sections: [{ heading: t('観測所別の値', 'Station readings'),
        paragraphs: result.missingStationIds.length ? [t('マスターに該当する観測所がない番号 ', 'Station numbers absent from the directory: ') + result.missingStationIds.join(', ')] : [],
        table: observationTable(result.rows) }],
    }
  }

  const region = q.get('region') ?? undefined
  const limit = numeric(q, 'limit') ?? defaultResultLimit
  const filters = {
    minElevation: numeric(q, 'min_elevation'), maxElevation: numeric(q, 'max_elevation'),
    minSnowDepth: numeric(q, 'min_snow_depth'), maxSnowDepth: numeric(q, 'max_snow_depth'),
    minSnowfall: numeric(q, 'min_snowfall'), maxSnowfall: numeric(q, 'max_snowfall'),
  }
  const sort = q.get('sort') ?? 'snowfall'
  const order = q.get('order') ?? 'desc'
  if ((sort !== 'snowfall' && sort !== 'snow_depth') || (order !== 'asc' && order !== 'desc')) throw new RangeError('sort / order')
  const result = await data.searchObservations({ region, hours, ...filters, sort, order, limit })
  const area = resolveRegionFilter(region)![lang]
  const bounds = [
    [t('最低標高', 'Minimum elevation'), filters.minElevation, 'm'], [t('最高標高', 'Maximum elevation'), filters.maxElevation, 'm'],
    [t('積雪深の下限', 'Minimum snow depth'), filters.minSnowDepth, 'cm'], [t('積雪深の上限', 'Maximum snow depth'), filters.maxSnowDepth, 'cm'],
    [t('降雪量の下限', 'Minimum snowfall'), filters.minSnowfall, 'cm'], [t('降雪量の上限', 'Maximum snowfall'), filters.maxSnowfall, 'cm'],
  ] as const
  return {
    title: t('積雪・降雪の観測値検索', 'Snow observation search'),
    description: t('最新の共通観測時刻について、指定したすべての条件に一致する観測所を表示します。', 'Stations matching all requested conditions at the latest common observation time.'),
    dataset: schema(['Snow depth', hours + '-hour snowfall'], area, result.observedAt),
    dataView: { facts: [
      { label: t('対象地域', 'Area'), value: area }, { label: observed, value: observedTime(result.observedAt) },
      { label: t('降雪量の集計期間', 'Snowfall period'), value: hours + t('時間', ' hours') },
      ...bounds.flatMap(([label, value, unit]) => value === undefined ? [] : [{ label, value: value + ' ' + unit }]),
      { label: t('並べ替え', 'Sort order'), value: (sort === 'snow_depth' ? depth : snowfall) + ' · ' + (order === 'asc' ? t('昇順', 'ascending') : t('降順', 'descending')) },
      { label: t('表示件数 / 該当件数', 'Shown / matched'), value: result.rows.length + ' / ' + result.total },
      { label: t('表示上限', 'Limit'), value: String(limit) },
      { label: sourceLabel, value: link(t('気象庁', 'JMA'), result.source) },
    ] },
    sections: [{ heading: t('条件に一致した観測所', 'Matching station readings'),
      paragraphs: result.total ? [] : [t('この条件に一致する観測値はありません。', 'No readings match these conditions.')],
      table: observationTable(result.rows) }],
  }
}
