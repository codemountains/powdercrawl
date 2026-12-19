import { HOUR } from '@powdercrawl/snow-data/jma/source';
import {
  defaultNearbyRadiusKm,
  defaultResultLimit,
  earlyMorningStartHourJst,
  maxResultLimit,
  overnightStartHourJst,
  resultLimitChoices,
  type SnowData,
  type SnowfallHours,
} from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { formatJstHour, latestJstHourBefore } from '@powdercrawl/snow-data/query/hourly-time';
import { coverage, dataFormat, schema } from '../data-format';
import {
  elementControls,
  type Locale,
  link,
  type Page,
  type PageContext,
  type Section,
  snowfallTotalsPath,
} from '../model';
import { elementParam, integerParam, numericParam, snowfallPeriodParam } from './params';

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

/** Start hours offered as links: an afternoon start, the default overnight start and an early-morning start. */
const presetStartHours = [16, overnightStartHourJst, earlyMorningStartHourJst];

type TimeWindowSnowfall = Awaited<ReturnType<SnowData['snowfallTotals']>>;

/** The counts, notes and table of time-window snowfall, which the rankings overview shares. */
export function timeWindowSnowfallSection(lang: Locale, result: TimeWindowSnowfall) {
  const { t, labels, stationCell, prefectureLink } = dataFormat(lang);
  // The same bounds as the total, so the linked rows' 1-hour snowfall adds up to it.
  const period = new URLSearchParams({
    from_jst: formatJstHour(Date.parse(result.start)),
    to_jst: formatJstHour(Date.parse(result.end)),
  });
  return {
    paragraphs: [
      t(
        '対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。',
        result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.',
      ),
      ...(result.missingStationIds?.length
        ? [
            t('マスターに該当する観測所がない番号 ', 'Station numbers absent from the directory: ') +
              result.missingStationIds.join(', '),
          ]
        : []),
      ...(result.unpublishedHours.length
        ? [
            t(
              'この期間には1時間降雪量が未公開の時刻があるため、合計を算出できる観測所はありません。',
              'Some hours in this period are not published yet, so no station has a total.',
            ),
          ]
        : result.eligible
          ? []
          : [t('この期間に合計を算出できる観測所はありません。', 'No station has a total for this period.')]),
    ],
    table: {
      rowHeader: 1,
      headers: [
        t('順位', 'Rank'),
        labels.station,
        t('時間帯降雪量', 'Time-window snowfall'),
        t('有効観測数 / 期待観測数', 'Valid / expected readings'),
        t('準正常値（AQC 1）の観測数', 'Quasi-normal readings (AQC 1)'),
        labels.prefecture,
        t('内訳', 'Breakdown'),
      ],
      rows: result.rows.map(({ rank, station, snowfall }) => [
        rank === null ? '—' : String(rank),
        stationCell(station),
        snowfall.value === null
          ? t('算出不可', 'Unavailable')
          : { kind: 'quantity' as const, unit: 'cm' as const, value: snowfall.value },
        snowfall.validCount + ' / ' + snowfall.expectedCount,
        String(snowfall.quasiNormalCount),
        prefectureLink(station),
        { ...link(t('毎時', 'Hourly'), station.url + '/hourly?' + period), nofollow: true as const },
      ]),
    },
  } satisfies Section;
}

export async function snowfallTotalsPage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, href, name, timestamp, timeLabel } = dataFormat(lang);
  const q = url.searchParams;
  const stationIds = q.get('station_ids')?.split(',');
  const region = q.get('region') ?? undefined;
  const limit = q.has('limit') ? integerParam(q, 'limit', defaultResultLimit, maxResultLimit) : undefined;
  const result = await data.snowfallTotals({
    from: q.get('from_jst') ?? undefined,
    to: q.get('to_jst') ?? undefined,
    stationIds,
    region,
    limit,
  });
  const area = stationIds ? undefined : resolveRegionFilter(region)!;
  const shown = limit ?? defaultResultLimit;
  const end = Date.parse(result.end);
  // Links keep the cached parameter order and an area's slug, so they need no redirect.
  const pageHref = (from: string | null, to: string | null, count = limit) => {
    const search = new URLSearchParams();
    if (from !== null) search.set('from_jst', from);
    if (to !== null) search.set('to_jst', to);
    if (stationIds) search.set('station_ids', stationIds.join(','));
    if (area?.id) search.set('region', area.id);
    if (count !== undefined && count !== defaultResultLimit) search.set('limit', String(count));
    return href(snowfallTotalsPath) + (search.size ? '?' + search : '');
  };
  // The default start keeps following the latest hour unless the page fixes an end.
  const presets = presetStartHours.map((hour) => {
    const start = latestJstHourBefore(end, hour);
    const target =
      hour === overnightStartHourJst
        ? pageHref(null, q.get('to_jst'))
        : pageHref(formatJstHour(start), formatJstHour(end));
    return {
      ...link(t(hour + '時から', 'From ' + String(hour).padStart(2, '0') + ':00'), target),
      current: Date.parse(result.start) === start,
    };
  });
  const place = area ? area[lang] : result.rows.map((row) => name(row.station)).join(', ');
  return {
    title: area
      ? t(area[lang] + 'の時間帯降雪量ランキング', area[lang] + ' time-window snowfall ranking')
      : t('観測所別の時間帯降雪量', 'Time-window snowfall by station'),
    description: t(
      '時間帯降雪量は、指定した時間帯の1時間降雪量を観測所ごとに Powdercrawl が合計した値です。多い順に並べ、降雪量が同じ地点は同順位です。開始時刻の観測は含まず、終了時刻の観測を含みます。時刻を指定しない場合は、直近の' +
        overnightStartHourJst +
        '時から最新の公開時刻までです。すべての時間にAQC 0または1の数値がある観測所だけを合計します。積雪深の増減とは別の値です。',
      'Time-window snowfall is Powdercrawl’s total of each station’s 1-hour snowfall over the chosen hours, ranked from most to least. Equal totals share a rank. The total excludes the reading at the start hour and includes the one at the end hour. Without times, the window runs from the latest ' +
        overnightStartHourJst +
        ':00 JST to the latest published hour. Only stations with a numeric AQC 0 or 1 reading for every hour have a total. This is snowfall, not the change in snow depth.',
    ),
    dataset: schema(['Time-window snowfall'], place, coverage(result.start, result.end)),
    dataView: {
      facts: [
        stationIds
          ? { label: t('指定した観測所番号', 'Requested station numbers'), value: stationIds.join(', ') }
          : { label: labels.area, value: place },
        {
          label: labels.period,
          value: { kind: 'parts', parts: [timestamp(result.start), ' – ', timestamp(result.end)] },
        },
        {
          label: t('合計した観測', 'Readings added'),
          value: {
            kind: 'parts',
            parts: [
              ...(result.hours === 1
                ? []
                : [timestamp(new Date(Date.parse(result.start) + HOUR).toISOString()), ' – ']),
              timestamp(result.end),
              t('（' + result.hours + '回）', ' (' + result.hours + (result.hours === 1 ? ' reading)' : ' readings)')),
            ],
          },
        },
        { label: t('1時間降雪量の最新公開時刻', 'Latest published hour'), value: timestamp(result.latestPublishedAt) },
        ...(result.unpublishedHours.length
          ? [
              {
                label: t('未公開の時刻', 'Unpublished hours'),
                value: result.unpublishedHours.map(timeLabel).join(t('、', ', ')),
              },
            ]
          : []),
        { label: labels.source, value: link(t('気象庁 アメダス', 'JMA AMeDAS'), result.source) },
      ],
      navigation: presets,
    },
    sections: [
      {
        heading: t('時間帯降雪量の順位', 'Totals by station'),
        ...timeWindowSnowfallSection(lang, result),
        controls: stationIds
          ? undefined
          : [...new Set([...resultLimitChoices, shown])]
              .sort((a, b) => a - b)
              .map((count) => ({
                ...link(t(count + '件', String(count)), pageHref(q.get('from_jst'), q.get('to_jst'), count)),
                current: count === shown,
              })),
      },
    ],
  };
}
