import { defaultResultLimit, defaultSnowfallHours, maxResultLimit, resultLimitChoices, snowfallHours, type SnowfallHours } from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { jma } from '@powdercrawl/snow-data/jma/source'
import { masterSource } from '@powdercrawl/snow-data/stations/master'
import { orderedRegionLists, prefectures } from '@powdercrawl/snow-data/stations/regions'
import { dataFormat, schema, timestamp } from './data-format'
import { integerParam } from './params'
import {
  link, rankingOverviewLimit, rankingPath, regionRanking, snowfallRankingPath,
  type Cell, type Page, type PageContext, type Section,
} from './model'

export async function regionsPage({ data, lang }: PageContext): Promise<Page> {
  const { t, labels, href } = dataFormat(lang)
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
      { label: labels.source, value: link(labels.stationDirectory, masterSource) },
    ] },
    sections: [
      areaSection(t('地方', 'Regions'), t('地方名', 'Region'), regions),
      areaSection(t('都道府県', 'Prefectures'), t('都道府県名', 'Prefecture'), prefectures),
    ],
  }
}

export async function regionPage({ data, path, lang }: PageContext, id: string): Promise<Page | null> {
  const { t, labels, href, stationCell, observedTime, metric } = dataFormat(lang)
  const result = await data.region(id)
  if (!result) return null
  return {
    title: result.name + t('の積雪観測', ' snow observations'),
    description: t('積雪深と24時間降雪量の観測時刻をそろえています。', 'Snow depth and 24-hour snowfall share one observation time.'),
    dataset: schema(['Snow depth', '24-hour snowfall'], result.name, result.observedAt),
    dataView: {
      facts: [
        { label: t('観測所数', 'Stations'), value: String(result.stations.length) },
        { label: labels.observed, value: observedTime(result.observedAt) },
      ],
      navigation: [
        { ...link(t('観測所別', 'By station'), href(path)), current: true },
        link(t('降雪量順', 'By snowfall'), href(regionRanking(id))),
      ],
    },
    sections: [{
      heading: t('地域内の観測所', 'Stations in this area'),
      table: { headers: [labels.station, labels.snowDepth, t('24時間降雪量', '24-hour snowfall'), labels.published], rows: result.stations.map(({ station, observation }) => [
        stationCell(station), metric(observation.snowDepth, 'snowDepth'), metric(observation.snowfall24h, 'snowfall'), timestamp(observation.publishedAt),
      ]) },
    }],
  }
}

/**
 * The ranking overview (`ranking` is null) shows the national top stations and links to every area.
 * A period ranking takes its area from the path, or from the `region` query when the redirect could not resolve it.
 */
export async function rankingPage(
  { data, url, lang }: PageContext, ranking: { region?: string; hours: SnowfallHours } | null,
): Promise<Page | null> {
  const { t, labels, href, stationCell, observedTime, annotatedMetric, prefectureLink } = dataFormat(lang)
  const query = url.searchParams
  const overview = ranking === null
  const limit = overview ? rankingOverviewLimit : integerParam(query, 'limit', defaultResultLimit, maxResultLimit)
  const region = overview ? undefined : ranking.region ?? query.get('region') ?? undefined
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
  const observed = { label: labels.observed, value: observedTime(result.observedAt) }
  const ranked: Section = {
    heading: overview ? t('全国の上位' + limit + '地点', 'Top ' + limit + ' stations in Japan') : t('順位と観測値', 'Ranked observations'),
    paragraphs: [
      t('対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。', result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.'),
      ...(result.rows.length ? [] : [t('この時刻に順位付けできる降雪量はありません。', 'There are no eligible snowfall readings at this reference time.')]),
    ],
    table: {
      presentation: 'ranking', periodHours: hours, rowHeader: 1,
      headers: [t('順位', 'Rank'), labels.station, t(hours + '時間降雪量', hours + '-hour snowfall'), labels.prefecture, labels.published],
      rows: result.rows.map(({ rank, station, observation, reading }) => [
        String(rank), stationCell(station), annotatedMetric(reading, 'snowfall'), prefectureLink(station), timestamp(observation.publishedAt),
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
          ...(rows.length ? { table: { headers: [t('地方', 'Region'), labels.prefecture], rows } }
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
