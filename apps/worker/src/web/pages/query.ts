import {
  defaultNearbyRadiusKm,
  defaultResultLimit,
  type SnowData,
  type SnowfallHours,
} from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { dataFormat, schema } from '../data-format';
import { elementControls, type Locale, link, type Page, type PageContext, type Section } from '../model';
import { elementParam, numericParam, snowfallPeriodParam } from './params';

// Pages whose query parameters define the view. Their canonical URLs keep the query.

type SnapshotRows = Awaited<ReturnType<SnowData['compare']>>['rows'];

function snapshotTable(lang: Locale, hours: SnowfallHours, rows: SnapshotRows): Section['table'] {
  const { t, labels, stationCell, metric, timestamp } = dataFormat(lang);
  return {
    headers: [
      labels.station,
      labels.elevation,
      labels.snowDepth,
      t(hours + '時間降雪量', hours + '-hour snowfall'),
      labels.published,
    ],
    rows: rows.map(({ station, observation, snowfall: reading }) => [
      stationCell(station),
      station.elevation + ' m',
      metric(observation.snowDepth, 'snowDepth'),
      metric(reading, 'snowfall'),
      timestamp(observation.publishedAt),
    ]),
  };
}

export async function nearbyPage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, href, stationCell, observationElements, timeLabel, timestamp } = dataFormat(lang);
  const q = url.searchParams;
  const latitude = numericParam(q, 'latitude');
  const longitude = numericParam(q, 'longitude');
  if (latitude === undefined || longitude === undefined) throw new RangeError('latitude / longitude');
  const radiusKm = numericParam(q, 'radius_km') ?? defaultNearbyRadiusKm;
  const limit = numericParam(q, 'limit') ?? defaultResultLimit;
  const result = await data.nearby({
    latitude,
    longitude,
    radiusKm,
    limit,
    element: elementParam(q),
    weatherFromJst: q.get('weather_from_jst') ?? undefined,
    weatherToJst: q.get('weather_to_jst') ?? undefined,
  });
  const window = result.weatherWindow;
  const amedas = 'https://www.jma.go.jp/bosai/amedas/';
  return {
    title: t('周辺の観測所', 'Nearby observation stations'),
    description: t(
      '指定した座標から観測所までの直線距離が短い順に表示します。',
      'Stations in order of straight-line distance from the requested coordinates.',
    ),
    dataset: { isBasedOn: window ? [result.source, amedas] : result.source },
    dataView: {
      facts: [
        { label: t('中心の緯度・経度', 'Center latitude, longitude'), value: latitude + ', ' + longitude },
        { label: t('検索半径', 'Radius'), value: radiusKm + ' km' },
        { label: t('表示件数 / 該当件数', 'Shown / matched'), value: result.stations.length + ' / ' + result.total },
        { label: t('表示上限', 'Limit'), value: String(limit) },
        { label: labels.source, value: link(labels.stationDirectory, result.source) },
        ...(window
          ? [
              {
                label: t('天気の対象時間（両端を含む）', 'Weather observation hours (inclusive)'),
                value: timeLabel(window.from) + (window.from === window.to ? '' : ' – ' + timeLabel(window.to)),
              },
              {
                label: t('天気のデータソース', 'Weather source'),
                value: link(t('気象庁 アメダス', 'JMA AMeDAS'), amedas),
              },
            ]
          : []),
      ],
    },
    sections: [
      {
        heading: window
          ? t('対象時間に天気を記録した周辺の観測所', 'Nearby stations reporting weather in these hours')
          : t('指定地点に近い観測所', 'Stations near this point'),
        controls: window ? undefined : elementControls(href('/stations/nearby'), q, lang),
        paragraphs: result.total
          ? []
          : [
              window
                ? t(
                    '検索半径内で、対象時間に公表された天気の値は見つかりませんでした。',
                    'No published weather code was found within this radius for the requested hours.',
                  )
                : t('半径内に観測所はありません。', 'There are no stations within this radius.'),
            ],
        table: {
          headers: [
            labels.station,
            t('距離', 'Distance'),
            labels.elevation,
            labels.prefecture,
            ...(window
              ? [
                  t('天気の記録時刻数 / 対象時刻数', 'Reported / requested hours'),
                  t('期間内の最終天気（コード）', 'Last reported weather (code)'),
                  labels.observed,
                  t('品質・データソース', 'Quality and source'),
                ]
              : [t('観測項目', 'Observations')]),
          ],
          rows: result.stations.map(({ station, distanceKm, weatherMatch }) => [
            stationCell(station),
            distanceKm + ' km',
            station.elevation + ' m',
            station.prefecture,
            ...(window && weatherMatch
              ? [
                  weatherMatch.reportedHours + ' / ' + window.requestedHours,
                  (weatherMatch.latest.label ?? t('コード', 'Code')) + ' (' + weatherMatch.latest.value + ')',
                  timestamp(weatherMatch.latest.observedAt),
                  {
                    kind: 'parts' as const,
                    parts: [
                      'AQC ' + weatherMatch.latest.quality + ' · ',
                      link(t('気象庁 アメダス', 'JMA AMeDAS'), weatherMatch.latest.sourceUrl),
                    ],
                  },
                ]
              : [observationElements(station)]),
          ]),
        },
      },
    ],
  };
}

export async function comparePage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, name, timestamp } = dataFormat(lang);
  const q = url.searchParams;
  const hours = snowfallPeriodParam(q);
  const ids = q.get('station_ids')?.split(',') ?? [];
  const result = await data.compare(ids, hours);
  return {
    title: t('観測所の積雪深・降雪量の比較', 'Compare station snow depth and snowfall'),
    description: t(
      '指定した観測所の積雪深と降雪量を同じ観測時刻で比較します。',
      'Compare snow depth and snowfall at the requested stations at the same observation time.',
    ),
    dataset: schema(
      ['Snow depth', hours + '-hour snowfall'],
      result.rows.map((r) => name(r.station)).join(', '),
      result.observedAt,
    ),
    dataView: {
      facts: [
        { label: t('指定した観測所番号', 'Requested station numbers'), value: ids.join(', ') },
        { label: labels.observed, value: timestamp(result.observedAt) },
        { label: t('降雪量の集計期間', 'Snowfall period'), value: hours + t('時間', ' hours') },
        { label: labels.source, value: link(t('気象庁', 'JMA'), result.source) },
      ],
    },
    sections: [
      {
        heading: t('観測所別の値', 'Station readings'),
        paragraphs: result.missingStationIds.length
          ? [
              t('マスターに該当する観測所がない番号 ', 'Station numbers absent from the directory: ') +
                result.missingStationIds.join(', '),
            ]
          : [],
        table: snapshotTable(lang, hours, result.rows),
      },
    ],
  };
}

export async function searchPage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, timestamp } = dataFormat(lang);
  const q = url.searchParams;
  const hours = snowfallPeriodParam(q);
  const snowfall = t(hours + '時間降雪量', hours + '-hour snowfall');
  const region = q.get('region') ?? undefined;
  const limit = numericParam(q, 'limit') ?? defaultResultLimit;
  const filters = {
    minElevation: numericParam(q, 'min_elevation'),
    maxElevation: numericParam(q, 'max_elevation'),
    minSnowDepth: numericParam(q, 'min_snow_depth'),
    maxSnowDepth: numericParam(q, 'max_snow_depth'),
    minSnowfall: numericParam(q, 'min_snowfall'),
    maxSnowfall: numericParam(q, 'max_snowfall'),
  };
  const sort = q.get('sort') ?? 'snowfall';
  const order = q.get('order') ?? 'desc';
  if ((sort !== 'snowfall' && sort !== 'snow_depth') || (order !== 'asc' && order !== 'desc'))
    throw new RangeError('sort / order');
  const result = await data.searchObservations({ region, hours, ...filters, sort, order, limit });
  const area = resolveRegionFilter(region)![lang];
  const bounds = [
    [t('標高の下限', 'Elevation at least'), filters.minElevation, 'm'],
    [t('標高の上限', 'Elevation at most'), filters.maxElevation, 'm'],
    [t('積雪深の下限', 'Snow depth at least'), filters.minSnowDepth, 'cm'],
    [t('積雪深の上限', 'Snow depth at most'), filters.maxSnowDepth, 'cm'],
    [t('降雪量の下限', 'Snowfall at least'), filters.minSnowfall, 'cm'],
    [t('降雪量の上限', 'Snowfall at most'), filters.maxSnowfall, 'cm'],
  ] as const;
  return {
    title: t('積雪深・降雪量の観測値検索', 'Snow observation search'),
    description: t(
      '最新の共通観測時刻について、指定したすべての条件に一致する観測所を表示します。',
      'Stations matching all requested conditions at the latest common observation time.',
    ),
    dataset: schema(['Snow depth', hours + '-hour snowfall'], area, result.observedAt),
    dataView: {
      facts: [
        { label: labels.area, value: area },
        { label: labels.observed, value: timestamp(result.observedAt) },
        { label: t('降雪量の集計期間', 'Snowfall period'), value: hours + t('時間', ' hours') },
        ...bounds.flatMap(([label, value, unit]) =>
          value === undefined ? [] : [{ label, value: value + ' ' + unit }],
        ),
        {
          label: t('並べ替え', 'Sort order'),
          value:
            (sort === 'snow_depth' ? labels.snowDepth : snowfall) +
            ' · ' +
            (order === 'asc' ? t('昇順', 'ascending') : t('降順', 'descending')),
        },
        { label: t('表示件数 / 該当件数', 'Shown / matched'), value: result.rows.length + ' / ' + result.total },
        { label: t('表示上限', 'Limit'), value: String(limit) },
        { label: labels.source, value: link(t('気象庁', 'JMA'), result.source) },
      ],
    },
    sections: [
      {
        heading: t('条件に一致した観測所', 'Matching station readings'),
        paragraphs: result.total
          ? []
          : [t('この条件に一致する観測値はありません。', 'No readings match these conditions.')],
        table: snapshotTable(lang, hours, result.rows),
      },
    ],
  };
}
