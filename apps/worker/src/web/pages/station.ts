import { jma } from '@powdercrawl/snow-data/jma/source';
import {
  dailyHistoryDayChoices,
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  historyHourChoices,
  type Observation,
  precipitationHours,
  type Station,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { comparisonCutoff, comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { masterSource } from '@powdercrawl/snow-data/stations/master';
import { areaByName, regionIds } from '@powdercrawl/snow-data/stations/regions';
import { coverage, type DisplayMetric, dataFormat, type MetricKind, qualityLabels, schema } from '../data-format';
import {
  type Cell,
  elementControls,
  forecastPointUrl,
  type Link,
  type Locale,
  link,
  type Page,
  type PageContext,
  regionRanking,
  type Section,
  type StationView,
  stationPath,
  translator,
  viewsForStation,
} from '../model';
import { elementParam, integerParam, numericParam } from './params';
import { stationWeather } from './weather-format';

const hourlySources = [jma, 'https://www.jma.go.jp/bosai/amedas/'];

function weatherElements(s: Station) {
  return (
    [
      ['precipitation', '降水量', 'precipitation'],
      ['temperature', '気温', 'temperature'],
      ['wind', '風', 'wind'],
    ] as const
  ).filter(([element]) => s.elements.includes(element));
}

function metricList(labels: string[], lang: Locale) {
  return lang === 'ja'
    ? labels.join('、')
    : new Intl.ListFormat('en').format(labels.map((label) => label.toLowerCase()));
}

function historyPeriodLabel(hours: number, lang: Locale) {
  if (lang === 'ja') return hours === 24 ? '24時間' : hours / 24 + '日間';
  return hours === 24 ? '24 hours' : hours / 24 + ' days';
}

function stationViewLabels(lang: Locale): Record<StationView, string> {
  const t = translator(lang);
  return {
    '': t('最新', 'Latest'),
    '/hourly': t('1時間ごと', 'Hourly'),
    '/daily': t('日ごと', 'Daily'),
    '/statistics': t('期間統計', 'Statistics'),
  };
}

function stationKit({ path, url, lang }: PageContext, id: string) {
  const f = dataFormat(lang);
  const { t, labels, href, stationCell, prefectureLink, timeLabel, timestamp } = f;
  const viewLabels = stationViewLabels(lang);
  const navigation = (s: Station): Link[] =>
    viewsForStation(s.elements).map((view) => {
      const target = stationPath(id, view);
      return {
        ...link(viewLabels[view], href(target) + (path === target ? url.search : '')),
        current: path === target,
      };
    });
  const stationFacts = (s: Station) => [
    { label: t('観測所番号', 'Station number'), value: s.id },
    { label: labels.prefecture, value: prefectureLink(s) },
  ];
  const availablePeriod = (from: string | null, to: string | null): Cell => {
    if (!from || !to) return t('期間内に保存された観測値はありません。', 'No observations stored in this window.');
    return from === to ? timestamp(from) : { kind: 'parts', parts: [timestamp(from), ' – ', timestamp(to)] };
  };
  const location = (s: Station): Section => ({
    heading: t('観測地点', 'Observation site'),
    table: {
      headers: [
        labels.station,
        t('所在地', 'Address'),
        labels.prefecture,
        t('緯度・経度', 'Latitude, longitude'),
        labels.elevation,
      ],
      rows: [
        [
          stationCell(s),
          s.address,
          prefectureLink(s),
          s.latitude.toFixed(5) + ', ' + s.longitude.toFixed(5),
          s.elevation + ' m',
        ],
        ...(['temperature', 'wind'] as const).flatMap((element) => {
          const site = s.sensorSites?.[element];
          if (!site) return [];
          return [
            [
              element === 'temperature'
                ? t('気温の観測地点', 'Temperature sensor site')
                : t('風の観測地点', 'Wind sensor site'),
              site.address,
              prefectureLink(s),
              site.latitude.toFixed(5) + ', ' + site.longitude.toFixed(5),
              site.elevation + ' m',
            ],
          ];
        }),
      ],
    },
  });
  const updateTimes =
    (csvMetrics: string) =>
    (hourly: string | null, csv: string | null): Cell =>
      hourly === csv || (hourly && csv && timeLabel(hourly) === timeLabel(csv))
        ? timestamp(csv)
        : {
            kind: 'parts',
            parts: [t('1時間降雪量 ', '1-hour snowfall '), timestamp(hourly), ' / ', csvMetrics + ' ', timestamp(csv)],
          };
  const periodSnowfall = (hours: number) => t(hours + '時間降雪量', hours + '-hour snowfall');
  const accumulation = t('対象日の累計降水量', 'Precipitation on the reporting day');
  const withReportingDate = (cell: Cell, date: string | null): Cell =>
    date ? { kind: 'parts', parts: [cell, t('（', ' ('), timestamp(date), t(' JST）', ' JST)')] } : cell;
  const fetched = t('取得時刻', 'Fetched');
  return {
    ...f,
    navigation,
    stationFacts,
    availablePeriod,
    location,
    updateTimes,
    periodSnowfall,
    accumulation,
    withReportingDate,
    fetched,
  };
}

export async function stationDirectoryPage({ data, url, lang }: PageContext): Promise<Page> {
  const { t, labels, href, stationCell, prefectureLink, elements, observationElements } = dataFormat(lang);
  const query = url.searchParams;
  const term = (query.get('q') ?? '').trim();
  const area = resolveRegionFilter(query.get('region') || undefined);
  if (!area) throw new RangeError('Unknown region');
  const region = area.id;
  const element = elementParam(query);
  const { stations, nationwideTotal } = await data.listStations({ query: term, region, element });
  const path = href('/stations');
  const scope: string[] = [];
  const filters: Array<[string, string]> = [];
  if (region) {
    scope.push(area[lang]);
    filters.push(['region', region]);
  }
  if (element) {
    scope.push(elements.find(({ id }) => id === element)!.label);
    filters.push(['element', element]);
  }
  if (term) scope.push(t('「' + term + '」の検索結果', 'Results for “' + term + '”'));
  const filtered = scope.length > 0;
  const navigation = filtered
    ? undefined
    : regionIds.map((id) => {
        const count = stations.filter((s) => s.regionId === id).length;
        const label = areaByName(id)![lang] + t(' ' + count + '件', ' (' + count + ')');
        const search = '?region=' + id;
        return { ...link(label, path + search), markdownHref: path + '.md' + search };
      });
  const detailHeaders = [labels.prefecture, labels.elevation, t('観測項目', 'Observations')];
  const legend = elements
    .filter(({ label, short }) => label !== short)
    .map(({ label, short }) => short + ' = ' + label)
    .join(t('、', ', '));
  return {
    title: [t('観測所一覧', 'Station directory'), ...scope].join(' · '),
    description: t(
      '気象庁の観測所を名前や地域、観測項目で検索できます。',
      'Find JMA stations by name, area and observation element.',
    ),
    dataset: { isBasedOn: masterSource },
    dataView: {
      schemaType: 'CollectionPage',
      facts: [
        { label: t('この表の観測所数', 'Stations in this table'), value: String(stations.length) },
        { label: t('全国の観測所数', 'Nationwide total'), value: String(nationwideTotal) },
        { label: labels.area, value: area[lang] },
        ...(term ? [{ label: t('検索語', 'Search term'), value: term }] : []),
        { label: labels.source, value: link(labels.stationDirectory, masterSource) },
      ],
      navigation,
      markdownList: {
        filtered,
        label: t('観測所のページ', 'Station page'),
        href: href('/stations/'),
        id: 'station_id',
      },
    },
    sections: [
      {
        search: { target: 'station', query: term, filters },
        // For Markdown, which has no search box and no links to the prefectures in its rows.
        controls: [link(t('都道府県別の観測値', 'Observations by prefecture'), href('/regions'))],
        links: filtered
          ? [{ ...link(t('すべての観測所を表示', 'Show all stations'), path), markdownHref: path + '.md' }]
          : undefined,
      },
      {
        heading: t('該当する観測所', 'Matching stations'),
        controls: elementControls(path, query, lang),
        paragraphs:
          stations.length === 0 ? [t('この条件に該当する観測所はありません。', 'No stations match this query.')] : [],
        table: {
          headers: [labels.station, ...detailHeaders],
          rows: stations.map((s) => [stationCell(s), prefectureLink(s), s.elevation + ' m', observationElements(s)]),
        },
        markdownTable: {
          legend,
          headers: [t('観測所', 'Station'), 'station_id', ...detailHeaders],
          rows: stations.map((s) => [
            stationCell(s).name,
            s.id,
            prefectureLink(s).label,
            s.elevation + ' m',
            observationElements(s, true),
          ]),
        },
      },
    ],
  };
}

export async function stationDailyPage(ctx: PageContext, id: string): Promise<Page | null> {
  const {
    t,
    labels,
    href,
    stationTitleName,
    stationLocation,
    reportingDate,
    annotatedMetric,
    timestamp,
    navigation,
    stationFacts,
    availablePeriod,
    location,
    fetched,
  } = stationKit(ctx, id);
  const days = integerParam(ctx.url.searchParams, 'days', dailyHistoryDefaultDays, dailyHistoryLimitDays);
  const result = await ctx.data.dailyHistory(id, days);
  if (!result) return null;
  const s = result.station;
  const snow = s.elements.includes('snow_depth');
  const rain = s.elements.includes('precipitation');
  if (!snow && !rain) return null;
  const columns = [
    ...(snow
      ? [t('日最深積雪', 'Daily maximum snow depth'), t('24時間降雪量の日最大値', 'Peak 24-hour snowfall')]
      : []),
    ...(rain ? [t('日降水量', 'Daily precipitation')] : []),
  ];
  const site = stationLocation(s);
  const metrics = metricList(columns, ctx.lang);
  return {
    title: stationTitleName(s) + t('の日別観測値', ' – daily observations'),
    description: t(
      `${site}で記録した前日までの${metrics}です。`,
      `Daily observations through yesterday at ${site} include ${metrics}.`,
    ),
    dataset: schema(
      snow ? ['Daily maximum snow depth', 'Daily maximum of rolling 24-hour snowfall'] : [],
      s,
      coverage(result.availableFrom, result.availableTo),
      rain ? ['Daily precipitation'] : [],
    ),
    dataView: {
      navigation: navigation(s),
      facts: [
        ...stationFacts(s),
        { label: t('表示期間', 'Requested window'), value: days + t('日間', days === 1 ? ' day' : ' days') },
        {
          label: t('取得済みの期間（JST）', 'Available dates (JST)'),
          value: availablePeriod(result.availableFrom, result.availableTo),
        },
      ],
    },
    sections: [
      {
        heading: t('日ごとの観測値', 'Daily observations'),
        controls: dailyHistoryDayChoices.map((d) => ({
          ...link(d + t('日間', ' days'), href(ctx.path) + '?days=' + d),
          current: d === days,
        })),
        table: {
          presentation: 'daily',
          visibleColumns: 1 + columns.length,
          headers: [
            t('対象日（JST）', 'Date (JST)'),
            ...columns,
            ...(snow ? [fetched, labels.published] : []),
            ...(rain
              ? [t('降水量の取得時刻', 'Precipitation fetched'), t('降水量の公開時刻', 'Precipitation published')]
              : []),
          ],
          rows: result.observations
            .toReversed()
            .map((o) => [
              reportingDate(o.date),
              ...(snow
                ? [annotatedMetric(o.snowDepthMax, 'snowDepth'), annotatedMetric(o.snowfall24hMax, 'snowfall')]
                : []),
              ...(rain ? [annotatedMetric(o.precipitationTotal, 'precipitation')] : []),
              ...(snow ? [timestamp(o.fetchedAt), timestamp(o.publishedAt)] : []),
              ...(rain ? [timestamp(o.precipitationTotal.fetchedAt), timestamp(o.precipitationTotal.publishedAt)] : []),
            ]),
        },
      },
      location(s),
    ],
  };
}

export async function stationHourlyPage(ctx: PageContext, id: string): Promise<Page | null> {
  const {
    t,
    labels,
    href,
    stationTitleName,
    stationLocation,
    timestamp,
    annotatedMetric,
    navigation,
    stationFacts,
    availablePeriod,
    location,
    updateTimes,
    periodSnowfall,
    periodPrecipitation,
    accumulation,
    withReportingDate,
    fetched,
  } = stationKit(ctx, id);
  const q = ctx.url.searchParams;
  const range = { from: q.get('from_jst') ?? undefined, to: q.get('to_jst') ?? undefined };
  const ranged = range.from !== undefined || range.to !== undefined;
  const requested = q.has('hours') ? integerParam(q, 'hours', defaultHistoryHours, historyLimitHours) : undefined;
  const result = await ctx.data.history(id, requested, range);
  if (!result) return null;
  const { hours } = result;
  const s = result.station;
  const snow = s.elements.includes('snow_depth');
  const rain = s.elements.includes('precipitation');
  const weather = stationWeather(
    s,
    ctx.lang,
    result.observations.map((o) => o.weather),
  );
  const times = snow
    ? updateTimes(t('気象庁 最新データCSV', 'JMA latest data CSV'))
    : (_: string | null, csv: string | null) => timestamp(csv);
  const keyPeriods = rain ? [1, 24] : [];
  const otherPeriods = rain ? precipitationHours.filter((h) => h !== 1 && h !== 24) : [];
  const snowColumns = snow ? [labels.snowDepth, periodSnowfall(1), periodSnowfall(24)] : [];
  const mainColumns = [
    labels.observed,
    ...snowColumns,
    ...keyPeriods.map(periodPrecipitation),
    ...weather.currentLabels,
  ];
  const site = stationLocation(s);
  const metrics = metricList([...snowColumns, ...weatherElements(s).map(([, ja, en]) => t(ja, en))], ctx.lang);
  return {
    title: stationTitleName(s) + t('の毎時観測値', ' – hourly observations'),
    description: t(`${site}で記録した毎時の${metrics}です。`, `Hourly observations at ${site} include ${metrics}.`),
    dataset: {
      ...schema(
        snow ? ['Snow depth', '1-hour snowfall', '24-hour snowfall'] : [],
        s,
        coverage(result.availableFrom, result.availableTo),
        rain ? [...precipitationHours.map((h) => h + '-hour precipitation'), 'Precipitation on the reporting day'] : [],
        weather.variables,
      ),
      isBasedOn: snow || weather.active ? hourlySources : [jma],
    },
    dataView: {
      navigation: navigation(s),
      facts: [
        ...stationFacts(s),
        {
          label: t('表示期間', 'Requested window'),
          value: {
            kind: 'parts',
            parts: [
              timestamp(result.start),
              ' – ',
              timestamp(result.end),
              t('（' + hours + '時間）', ' (' + hours + (hours === 1 ? ' hour)' : ' hours)')),
            ],
          },
        },
        {
          label: t('取得済みの期間', 'Available observations'),
          value: availablePeriod(result.availableFrom, result.availableTo),
        },
      ],
    },
    sections: [
      {
        heading: t('時間ごとの観測値', 'Hourly observations'),
        controls: [
          ...(ranged
            ? [{ ...link(t('指定期間', 'Selected period'), href(ctx.path) + ctx.url.search), current: true }]
            : []),
          ...historyHourChoices.map((h) => ({
            ...link(historyPeriodLabel(h, ctx.lang), href(ctx.path) + '?hours=' + h),
            current: !ranged && h === hours,
          })),
        ],
        table: {
          presentation: 'hourly',
          visibleColumns: mainColumns.length,
          headers: [
            ...mainColumns,
            ...(rain ? [...otherPeriods.map(periodPrecipitation), accumulation] : []),
            ...weather.detailLabels,
            ...(snow || rain ? [fetched, labels.published] : []),
            ...(weather.active
              ? [
                  t('気象観測値の取得時刻', 'Weather observations fetched'),
                  t('気象観測値の公開時刻', 'Weather observations published'),
                ]
              : []),
          ],
          rows: result.observations
            .toReversed()
            .map((o) => [
              timestamp(o.observedAt),
              ...(snow
                ? [
                    annotatedMetric(o.snowDepth, 'snowDepth'),
                    annotatedMetric(o.snowfall1h, 'snowfall'),
                    annotatedMetric(o.snowfall24h, 'snowfall'),
                  ]
                : []),
              ...keyPeriods.map((hours) =>
                annotatedMetric(o.precipitationPeriods.find((p) => p.hours === hours)!, 'precipitation'),
              ),
              ...weather.currentCells(o.weather),
              ...(rain
                ? [
                    ...otherPeriods.map((hours) =>
                      annotatedMetric(o.precipitationPeriods.find((p) => p.hours === hours)!, 'precipitation'),
                    ),
                    withReportingDate(annotatedMetric(o.precipitationToday, 'precipitation'), o.precipitationDate),
                  ]
                : []),
              ...weather.historyDetails(o),
              ...(snow || rain
                ? [times(o.snowfall1h.fetchedAt, o.fetchedAt), times(o.snowfall1h.publishedAt, o.publishedAt)]
                : []),
              ...(weather.active
                ? [timestamp(o.weather?.fetchedAt ?? null), timestamp(o.weather?.publishedAt ?? null)]
                : []),
            ]),
        },
      },
      location(s),
    ],
  };
}

export async function stationLatestPage(ctx: PageContext, id: string): Promise<Page | null> {
  const {
    t,
    tr,
    labels,
    href,
    stationTitleName,
    stationLocation,
    timestamp,
    reportingDate,
    value,
    quality,
    isNormalQuality,
    metricSource,
    metric,
    navigation,
    stationFacts,
    location,
    periodSnowfall,
    periodPrecipitation,
    accumulation,
    withReportingDate,
    fetched,
  } = stationKit(ctx, id);
  const result = await ctx.data.latest(id);
  if (!result) return null;
  const { station: s, observation: obs, seasonSnowfall } = result;
  const snow = s.elements.includes('snow_depth');
  const rain = s.elements.includes('precipitation');
  const weather = stationWeather(s, ctx.lang, [obs.weather]);
  const depth = labels.snowDepth;
  const hourlySnowfall = periodSnowfall(1);
  const snowfall = periodSnowfall(24);
  const csvMetrics = snow
    ? t('積雪深・3〜72時間の降雪量', 'Depth and 3–72-hour snowfall') + (rain ? t('・降水量', ' and precipitation') : '')
    : t('降水量', 'Precipitation');
  const stationName = stationTitleName(s);
  const summaryReading = (m: DisplayMetric, kind: MetricKind): Cell => ({
    kind: 'reading',
    value: value(m, kind),
    quality:
      (m.state === 'observed' || m.state === 'no_phenomenon') && m.quality !== null && !isNormalQuality(m)
        ? quality(m)
        : undefined,
  });
  const summaryAt = snow || rain ? obs.observedAt : (obs.weather?.observedAt ?? null);
  const time = timestamp(summaryAt);
  const summaryTime: Cell =
    summaryAt && Date.parse(summaryAt) < comparisonCutoff(ctx.data.now)
      ? {
          kind: 'parts',
          parts: [
            time,
            t('（' + comparisonWindowHours + '時間超前）', ' (over ' + comparisonWindowHours + ' hours old)'),
          ],
        }
      : time;
  const metricRow = (label: Cell, m: DisplayMetric, kind: MetricKind, observedAt: string | null): Cell[] => [
    label,
    { kind: 'reading', value: value(m, kind) },
    m.state === 'observed' || m.state === 'no_phenomenon' ? timestamp(observedAt) : '—',
    quality(m),
    m.sourceUrl ? link(metricSource(m), m.sourceUrl) : '—',
  ];
  const endpoint = ({ observedAt, snowDepth }: Pick<Observation, 'observedAt' | 'snowDepth'>): Cell => {
    const reading = value(snowDepth, 'snowDepth');
    const code = snowDepth.quality;
    const note = code !== null && code >= 2 && code <= 5 ? qualityLabels[code] : undefined;
    return {
      kind: 'parts',
      parts: [
        timestamp(observedAt),
        ' ',
        {
          kind: 'reading',
          value: reading,
          quality: note && tr(note),
          source: snowDepth.sourceUrl ? link(metricSource(snowDepth), snowDepth.sourceUrl) : undefined,
        },
      ],
    };
  };
  const signedChange = (value: number) => (value > 0 ? '+' : '') + value + ' cm';
  const observedRows = result.snowDepthChanges.flatMap(({ hours, observedSpan }) => {
    if (!observedSpan) return [];
    return [
      [
        t(hours / 24 + '日間のうち', 'Within ' + hours / 24 + ' days'),
        signedChange(observedSpan.value),
        endpoint(observedSpan.start),
        endpoint(observedSpan.end),
      ],
    ];
  });
  const snowSections: Section[] = snow
    ? [
        {
          heading: t('積雪深と降雪量', 'Snow depth and snowfall'),
          table: {
            presentation: 'latest',
            headers: [labels.metric, labels.value, labels.observed, labels.quality, labels.source],
            rows: [
              metricRow(depth, obs.snowDepth, 'snowDepth', obs.observedAt),
              metricRow(hourlySnowfall, obs.snowfall1h, 'snowfall', obs.snowfall1h.observedAt),
              metricRow(snowfall, obs.snowfall24h, 'snowfall', obs.observedAt),
            ],
          },
        },
        {
          heading: t('期間別の降雪量', 'Snowfall by period'),
          table: {
            headers: [labels.period, labels.value, labels.observed, labels.quality, labels.source],
            rows: obs.snowfallPeriods.map((reading) =>
              metricRow(periodSnowfall(reading.hours), reading, 'snowfall', obs.observedAt),
            ),
          },
        },
        {
          heading: t('シーズン累積降雪量', 'Season snowfall total'),
          ...(seasonSnowfall
            ? {
                table: {
                  headers: [
                    t('起算日（JST）', 'Start date (JST)'),
                    t('集計終了日（JST）', 'Through (JST)'),
                    t('気象庁の累積値', 'JMA total'),
                    fetched,
                    labels.published,
                  ],
                  rows: [
                    [
                      timestamp(seasonSnowfall.startDate),
                      reportingDate(seasonSnowfall.endDate, true),
                      metric(seasonSnowfall, 'snowfall', 'visible'),
                      timestamp(seasonSnowfall.fetchedAt),
                      timestamp(seasonSnowfall.publishedAt),
                    ],
                  ],
                },
              }
            : {
                paragraphs: [
                  t(
                    'この観測所のシーズン累積値はまだ取得されていません。',
                    'No season total is available for this station yet.',
                  ),
                ],
              }),
        },
        {
          heading: t('積雪深の変化', 'Snow depth change'),
          paragraphs: [
            t(
              'Powdercrawl が終了時の積雪深から開始時の積雪深を引いて計算します。',
              'Powdercrawl calculates the change by subtracting the starting snow depth from the ending snow depth.',
            ),
          ],
          table: {
            headers: [
              t('比較期間', 'Period'),
              t('変化量', 'Change'),
              t('開始時の積雪深', 'Starting snow depth'),
              t('終了時の積雪深', 'Ending snow depth'),
            ],
            rows: result.snowDepthChanges.map((change) => [
              t(change.hours / 24 + '日前比', change.hours / 24 + '-day change'),
              change.value === null
                ? t('算出不可', 'Unavailable')
                : signedChange(change.value) + (change.zeroAssumedAt ? t('（参考値）', ' (estimate)') : ''),
              endpoint(change.start),
              endpoint(change.end),
            ]),
          },
        },
        ...(observedRows.length
          ? [
              {
                heading: t('観測で確認できた変化', 'Change between available observations'),
                paragraphs: [
                  t(
                    '対象期間内の最初と最後の有効な観測値を使って、その2時点間の積雪深の変化を示します。',
                    'The change covers the first and last valid snow depth readings available within each period.',
                  ),
                ],
                table: {
                  headers: [
                    t('対象期間', 'Period'),
                    t('観測値の差', 'Observed change'),
                    t('最初の観測値', 'First reading'),
                    t('最後の観測値', 'Last reading'),
                  ],
                  rows: observedRows,
                },
              },
            ]
          : []),
      ]
    : [];
  const rain24h = obs.precipitationPeriods?.find((p) => p.hours === 24);
  const precipitationSections: Section[] = rain
    ? [
        {
          heading: t('期間別の降水量', 'Precipitation by period'),
          table: {
            headers: [labels.period, labels.value, labels.observed, labels.quality, labels.source],
            rows: [
              ...obs.precipitationPeriods.map((p) =>
                metricRow(periodPrecipitation(p.hours), p, 'precipitation', obs.observedAt),
              ),
              metricRow(
                withReportingDate(accumulation, obs.precipitationDate),
                obs.precipitationToday,
                'precipitation',
                obs.observedAt,
              ),
            ],
          },
        },
      ]
    : [];
  const otherElements = weatherElements(s);
  const metrics = metricList(
    [
      ...(snow ? [t('積雪深', 'snow depth'), t('過去24時間の降雪量', 'snowfall over the past 24 hours')] : []),
      ...otherElements.map(([, ja, en]) => t(ja, en)),
    ],
    ctx.lang,
  );
  const snowTitleEn = ['snow depth', '24-hour snowfall', ...otherElements.map(([, , en]) => en)];
  const site = stationLocation(s);
  const description = t(
    `${site}で記録した最新の観測値（${metrics}）と対象日の集計値です。`,
    `Latest observations (${metrics}) and reporting-day aggregates at ${site}.`,
  );
  const views = navigation(s);
  if (ctx.forecastEnabled) {
    views.push({
      label: t('この地点の予報を見る', 'View forecast for this location'),
      href: forecastPointUrl(ctx.url.origin, ctx.lang, s).href,
      nofollow: true,
    });
  }
  return {
    title: snow
      ? t(
          stationName + 'の' + ['積雪深・24時間降雪量', ...otherElements.map(([, ja]) => ja)].join('、'),
          stationName +
            ' – ' +
            snowTitleEn.slice(0, -1).join(', ') +
            (snowTitleEn.length > 2 ? ',' : '') +
            ' and ' +
            snowTitleEn[snowTitleEn.length - 1],
        )
      : t(
          stationName + 'の' + dataFormat('ja').observationElements(s),
          stationName + ' – ' + dataFormat('en').observationElements(s).toLowerCase(),
        ),
    description,
    dataset: {
      ...schema(
        snow
          ? [
              'Snow depth',
              '1-hour snowfall',
              ...snowfallHours.map((h) => h + '-hour snowfall'),
              'Season snowfall total',
              'Snow depth change',
            ]
          : [],
        s,
        undefined,
        rain
          ? [
              ...obs.precipitationPeriods.map((p) => p.hours + '-hour precipitation'),
              'Precipitation on the reporting day',
            ]
          : [],
        weather.variables,
      ),
      isBasedOn: snow || weather.active ? hourlySources : [jma],
    },
    dataView: {
      navigation: views,
      facts: [
        ...(snow
          ? [
              { label: depth, value: summaryReading(obs.snowDepth, 'snowDepth') },
              { label: snowfall, value: summaryReading(obs.snowfall24h, 'snowfall') },
            ]
          : []),
        ...(rain && rain24h
          ? [{ label: periodPrecipitation(24), value: summaryReading(rain24h, 'precipitation') }]
          : []),
        {
          label: snow
            ? t('積雪深・24時間降雪量の基準時刻', 'Reference time for depth and 24-hour snowfall')
            : labels.observed,
          value: summaryTime,
        },
        ...stationFacts(s),
      ],
    },
    sections: [
      ...snowSections,
      ...precipitationSections,
      ...weather.sections(obs),
      {
        heading: t('観測と更新', 'Observation and update times'),
        table: {
          headers: [labels.metric, labels.observed, fetched, labels.published],
          rows: [
            ...(snow
              ? [
                  [
                    hourlySnowfall,
                    timestamp(obs.snowfall1h.observedAt),
                    timestamp(obs.snowfall1h.fetchedAt),
                    timestamp(obs.snowfall1h.publishedAt),
                  ],
                ]
              : []),
            ...(snow || rain
              ? [[csvMetrics, timestamp(obs.observedAt), timestamp(obs.fetchedAt), timestamp(obs.publishedAt)]]
              : []),
            ...(weather.active
              ? [
                  [
                    t('毎時の気象観測値（アメダス）', 'Hourly weather observations (AMeDAS)'),
                    timestamp(obs.weather?.observedAt ?? null),
                    timestamp(obs.weather?.fetchedAt ?? null),
                    timestamp(obs.weather?.publishedAt ?? null),
                  ],
                ]
              : []),
          ],
        },
      },
      {
        ...location(s),
        links: snow
          ? [
              link(
                t('地域の24時間降雪量ランキング', 'Area 24-hour snowfall ranking'),
                href(regionRanking(s.prefectureId)),
              ),
            ]
          : [],
      },
    ],
  };
}

export async function stationStatisticsPage({ data, path, url, lang }: PageContext, id: string): Promise<Page | null> {
  const { t, labels, href, stationTitleName, stationLocation, stationCell, timestamp } = dataFormat(lang);
  const result = await data.statistics(id, numericParam(url.searchParams, 'hours'));
  if (!result?.station.elements.includes('snow_depth')) return null;
  const { station, hours, start, end, snowDepth } = result;
  const site = stationLocation(station);
  const viewLabels = stationViewLabels(lang);
  const amount = (value: number | null): Cell =>
    value === null ? t('算出不可', 'Unavailable') : { kind: 'quantity', unit: 'cm', value };
  return {
    title: stationTitleName(station) + t('の積雪深の期間統計', ' – snow depth statistics'),
    description: t(
      `${site}における指定期間の積雪深の最小値・最大値・平均値です。気象庁の品質コードが8または5の毎時観測値から算出しています。`,
      `Minimum, maximum, and mean snow depth at ${site} during the requested period, calculated from hourly readings with JMA quality code 8 or 5.`,
    ),
    dataset: schema(['Minimum snow depth', 'Maximum snow depth', 'Mean snow depth'], station, coverage(start, end)),
    dataView: {
      facts: [
        { label: labels.station, value: stationCell(station) },
        {
          label: t('対象の観測時刻', 'Observation hours'),
          value: { kind: 'parts', parts: [timestamp(start), ' – ', timestamp(end)] },
        },
        { label: labels.period, value: hours + t('時間', ' hours') },
        {
          label: t('最後の有効な観測値', 'Last valid reading'),
          value: result.lastValidObservedAt
            ? timestamp(result.lastValidObservedAt)
            : t('有効な観測値なし', 'No valid readings'),
        },
        { label: labels.source, value: link(t('気象庁', 'JMA'), result.source) },
      ],
      navigation: [
        link(viewLabels[''], station.url),
        link(viewLabels['/hourly'], result.historyUrl),
        link(viewLabels['/daily'], station.url + '/daily'),
        { ...link(viewLabels['/statistics'], result.url), current: true },
      ],
    },
    sections: [
      {
        heading: t('有効な観測値による集計', 'Statistics from valid readings'),
        controls: historyHourChoices.map((n) => ({
          ...link(historyPeriodLabel(n, lang), href(path) + '?hours=' + n),
          current: n === hours,
        })),
        table: {
          headers: [labels.metric, labels.value],
          rows: [
            [t('最小積雪深', 'Minimum snow depth'), amount(snowDepth.min)],
            [t('最大積雪深', 'Maximum snow depth'), amount(snowDepth.max)],
            [t('平均積雪深', 'Mean snow depth'), amount(snowDepth.mean)],
            [
              t('有効観測数 / 期待観測数', 'Valid / expected readings'),
              snowDepth.validCount + ' / ' + snowDepth.expectedCount,
            ],
            [
              t('充足率', 'Coverage'),
              { kind: 'quantity', value: Math.round(snowDepth.coverage * 10000) / 100, unit: '%' },
            ],
            [t('準正常値（品質5）の観測数', 'Quasi-normal readings (quality 5)'), String(snowDepth.quasiNormalCount)],
          ],
        },
        links: [
          link(t('集計に使った毎時の観測値とデータソース', 'Hourly readings and their sources'), result.historyUrl),
        ],
      },
    ],
  };
}
