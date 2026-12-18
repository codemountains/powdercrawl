import { jma } from '@powdercrawl/snow-data/jma/source';
import {
  defaultResultLimit,
  defaultSnowfallHours,
  maxResultLimit,
  overnightStartHourJst,
  resultLimitChoices,
  type SnowfallHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { masterSource } from '@powdercrawl/snow-data/stations/master';
import {
  areaByName,
  multiPrefectureArea,
  multiPrefectureAreaIds,
  orderedRegionLists,
  prefectures,
} from '@powdercrawl/snow-data/stations/regions';
import { dataFormat, schema } from '../data-format';
import {
  type Cell,
  type Locale,
  link,
  type Page,
  type PageContext,
  rankingOverviewLimit,
  rankingPath,
  regionRanking,
  type Section,
  snowfallRankingPath,
  snowfallTotalsPath,
  snowfallTotalsUrl,
} from '../model';
import { integerParam } from './params';
import { timeWindowSnowfallSection } from './query';

function memberNames(id: string | undefined, lang: Locale) {
  return id
    ? multiPrefectureArea(id)
        ?.prefectureIds.map((prefecture) => areaByName(prefecture)![lang])
        .join(lang === 'ja' ? '、' : ', ')
    : undefined;
}

export async function regionsPage({ data, lang }: PageContext): Promise<Page> {
  const { t, labels, href } = dataFormat(lang);
  const all = await data.regions();
  const snowyAreas = new Set(all.filter((area) => area.snowCount > 0).map((area) => area.id));
  const { regions, multiPrefectureAreas, prefectures } = orderedRegionLists(all);
  const areaSection = (
    heading: string,
    nameColumn: string,
    areas: typeof regions,
    includeMembers = false,
  ): Section => ({
    heading,
    table: {
      headers: [
        nameColumn,
        t('観測所数', 'Station count'),
        ...(includeMembers ? [t('対象の都道府県', 'Prefectures covered')] : []),
        t('ランキング', 'Ranking'),
      ],
      rows: areas.map((area) => [
        link(area.name, href('/regions/' + area.id)),
        String(area.count),
        ...(includeMembers ? [memberNames(area.id, lang)!] : []),
        snowyAreas.has(area.id) ? link(t('24時間降雪量', '24-hour snowfall'), href(regionRanking(area.id))) : '—',
      ]),
    },
  });
  return {
    title: t('地域別の観測所', 'Observation stations by area'),
    description: t(
      '地方と広域エリアの観測所数は、それぞれに含まれる都道府県の合計です。複数のエリアに含まれる観測所もあります。',
      'Station counts for each region and multi-prefecture area are the sum of its prefectural counts. A station can belong to several areas.',
    ),
    dataset: { isBasedOn: masterSource },
    dataView: {
      schemaType: 'CollectionPage',
      facts: [
        { label: t('掲載地方数', 'Regions listed'), value: String(regions.length) },
        { label: t('掲載広域エリア数', 'Multi-prefecture areas listed'), value: String(multiPrefectureAreas.length) },
        { label: t('掲載都道府県数', 'Prefectures listed'), value: String(prefectures.length) },
        { label: labels.source, value: link(labels.stationDirectory, masterSource) },
      ],
    },
    sections: [
      areaSection(t('地方', 'Regions'), t('地方名', 'Region'), regions),
      areaSection(t('広域エリア', 'Multi-prefecture areas'), t('エリア名', 'Area'), multiPrefectureAreas, true),
      areaSection(t('都道府県', 'Prefectures'), t('都道府県名', 'Prefecture'), prefectures),
    ],
  };
}

export async function regionPage({ data, path, lang }: PageContext, id: string): Promise<Page | null> {
  const { t, labels, href, stationCell, observationElements, timestamp, metric } = dataFormat(lang);
  const result = await data.region(id);
  if (!result) return null;
  const hasSnow = result.stations.some(({ station }) => station.elements.includes('snow_depth'));
  const hasRain = result.stations.some(({ station }) => station.elements.includes('precipitation'));
  const members = memberNames(id, lang);
  return {
    title: result.name + t('の観測値', ' observations'),
    description: t(
      result.name + 'の観測所の最新値を、同じ観測時刻にそろえて観測所ごとに表示します。',
      'Latest readings at each station in ' + result.name + ', aligned to a common observation time.',
    ),
    dataset: schema(
      hasSnow ? ['Snow depth', '24-hour snowfall'] : [],
      result.name,
      result.observedAt,
      hasRain ? ['24-hour precipitation'] : [],
    ),
    dataView: {
      facts: [
        ...(members ? [{ label: t('対象の都道府県', 'Prefectures covered'), value: members }] : []),
        { label: t('観測所数', 'Station count'), value: String(result.stations.length) },
        { label: labels.observed, value: timestamp(result.observedAt) },
      ],
      navigation: [
        { ...link(t('観測所別', 'By station'), href(path)), current: true },
        ...(hasSnow ? [link(t('降雪量順', 'By snowfall'), href(regionRanking(id)))] : []),
      ],
    },
    sections: [
      {
        heading: t('地域内の観測所', 'Stations in this area'),
        table: {
          headers: [
            labels.station,
            ...(hasSnow ? [labels.snowDepth, t('24時間降雪量', '24-hour snowfall')] : []),
            ...(hasRain ? [t('24時間降水量', '24-hour precipitation')] : []),
            labels.published,
            t('観測項目', 'Observations'),
          ],
          rows: result.stations.map(({ station, observation }) => [
            stationCell(station),
            ...(hasSnow
              ? station.elements.includes('snow_depth')
                ? [metric(observation.snowDepth, 'snowDepth'), metric(observation.snowfall24h, 'snowfall')]
                : ['—', '—']
              : []),
            ...(hasRain
              ? [
                  station.elements.includes('precipitation')
                    ? metric(observation.precipitation24h, 'precipitation')
                    : '—',
                ]
              : []),
            timestamp(observation.publishedAt),
            observationElements(station),
          ]),
        },
      },
    ],
  };
}

export async function rankingPage(
  { data, url, lang }: PageContext,
  ranking: { region?: string; hours: SnowfallHours } | null,
): Promise<Page | null> {
  const { t, labels, href, stationCell, timestamp, timeLabel, annotatedMetric, prefectureLink } = dataFormat(lang);
  const query = url.searchParams;
  const overview = ranking === null;
  const limit = overview ? rankingOverviewLimit : integerParam(query, 'limit', defaultResultLimit, maxResultLimit);
  const region = overview ? undefined : (ranking.region ?? query.get('region') ?? undefined);
  const hours = ranking?.hours ?? defaultSnowfallHours;
  const area = ranking?.region ? areaByName(ranking.region) : resolveRegionFilter(region);
  if (!area || (ranking?.region && !area.id)) return null;
  const members = memberNames(area.id, lang);
  const [result, snowAreas, timeWindow] = await Promise.all([
    data.rankings({ region: area.id, hours, limit }),
    overview ? data.snowAreas() : new Set<string>(),
    overview ? data.snowfallTotals({ limit }) : undefined,
  ]);
  const resultPath = snowfallRankingPath(hours, area.id);
  const chooseArea = link(t('地域を選ぶ', 'Choose an area'), href('/rankings') + '#areas');
  const timeWindowLink = link(t('時間帯', 'Time window'), href(snowfallTotalsUrl(area.id)));
  const description = t(
    area[lang] +
      'の観測所を、気象庁が同じ観測時刻に観測した' +
      hours +
      '時間降雪量の多い順に並べます。降雪量が同じ地点は同順位です。',
    'Stations in ' +
      area[lang] +
      ' ranked by ' +
      hours +
      '-hour snowfall at the same JMA observation time. Equal totals share a rank.',
  );
  const observed = { label: labels.observed, value: timestamp(result.observedAt) };
  const ranked: Section = {
    heading: overview
      ? t('24時間降雪量の上位' + limit + '地点', 'Top ' + limit + ' by 24-hour snowfall')
      : t('順位と観測値', 'Ranked observations'),
    paragraphs: [
      t(
        '対象 ' + result.total + '地点、採用 ' + result.eligible + '地点、除外 ' + result.excluded + '地点。',
        result.total + ' stations considered, ' + result.eligible + ' eligible, ' + result.excluded + ' excluded.',
      ),
      ...(result.rows.length
        ? []
        : [
            t(
              'この時刻に順位付けできる降雪量はありません。',
              'There are no eligible snowfall readings at this reference time.',
            ),
          ]),
    ],
    table: {
      presentation: 'ranking',
      periodHours: hours,
      rowHeader: 1,
      headers: [
        t('順位', 'Rank'),
        labels.station,
        t(hours + '時間降雪量', hours + '-hour snowfall'),
        labels.prefecture,
        labels.published,
      ],
      rows: result.rows.map(({ rank, station, observation, reading }) => [
        String(rank),
        stationCell(station),
        annotatedMetric(reading, 'snowfall'),
        prefectureLink(station),
        timestamp(observation.publishedAt),
      ]),
    },
  };
  if (timeWindow) {
    const groups = new Map<string, Cell[]>();
    for (const prefecture of prefectures.values()) {
      const { id, regionId } = prefecture;
      if (!snowAreas.has(regionId)) continue;
      const parts = groups.get(regionId) ?? [];
      if (id !== regionId && snowAreas.has(id)) {
        if (parts.length) parts.push(' · ');
        parts.push(link(prefecture[lang], href(regionRanking(id))));
      }
      groups.set(regionId, parts);
    }
    const rows = Array.from(groups, ([id, parts]): Cell[] => [
      link(areaByName(id)![lang], href(regionRanking(id))),
      parts.length ? { kind: 'parts', parts } : '—',
    ]);
    const multiPrefectureRows = multiPrefectureAreaIds
      .filter((id) => snowAreas.has(id))
      .map((id) => [link(areaByName(id)![lang], href(regionRanking(id))), memberNames(id, lang)!]);
    const windowSection = timeWindowSnowfallSection(lang, timeWindow);
    const readings = t(
      '（' + timeWindow.hours + '回）',
      ' (' + timeWindow.hours + (timeWindow.hours === 1 ? ' reading)' : ' readings)'),
    );
    return {
      title: t('降雪量ランキング', 'Snowfall rankings'),
      description: t(
        '全国の観測所を、24時間降雪量と時間帯降雪量の多い順に並べます。24時間降雪量は気象庁が同じ観測時刻に観測した値、時間帯降雪量は直近の' +
          overnightStartHourJst +
          '時から最新の公開時刻までの1時間降雪量を Powdercrawl が合計した値です。降雪量が同じ地点は同順位です。地方・広域エリア・都道府県別のランキングも選べます。',
        'Stations across Japan ranked by 24-hour snowfall and by time-window snowfall. 24-hour snowfall is JMA’s value for one observation time. Time-window snowfall is Powdercrawl’s total of 1-hour snowfall from the latest ' +
          overnightStartHourJst +
          ':00 JST to the latest published hour. Equal totals share a rank. Rankings by region, multi-prefecture area and prefecture are also available.',
      ),
      dataset: { isBasedOn: [jma, masterSource] },
      dataView: {
        schemaType: 'CollectionPage',
        facts: [
          { label: t('24時間降雪量の観測時刻', '24-hour snowfall observed'), value: timestamp(result.observedAt) },
          {
            label: t('時間帯降雪量の期間', 'Time window'),
            value: {
              kind: 'parts',
              parts: [timestamp(timeWindow.start), ' – ', timestamp(timeWindow.end), readings],
            },
          },
        ],
      },
      sections: [
        {
          ...ranked,
          links: [
            link(
              t('24時間降雪量の全国ランキングを見る', 'View the national 24-hour snowfall ranking'),
              href(rankingPath),
            ),
          ],
        },
        {
          heading: t('時間帯降雪量の上位' + limit + '地点', 'Top ' + limit + ' by time-window snowfall'),
          ...windowSection,
          // The 24-hour table sits between this table and the period at the top of the page.
          paragraphs: [
            t(
              timeLabel(timeWindow.start) + ' から ' + timeLabel(timeWindow.end) + ' までの合計です' + readings + '。',
              'Totals from ' + timeLabel(timeWindow.start) + ' to ' + timeLabel(timeWindow.end) + readings + '.',
            ),
            ...windowSection.paragraphs,
          ],
          links: [
            link(
              t('時間帯降雪量の全国ランキングを見る', 'View the national time-window snowfall ranking'),
              href(snowfallTotalsPath),
            ),
          ],
        },
        {
          id: 'areas',
          heading: t('地方・都道府県別のランキング', 'Rankings by region and prefecture'),
          ...(rows.length
            ? { table: { headers: [t('地方', 'Region'), labels.prefecture], rows } }
            : { paragraphs: [t('掲載できる地域はありません。', 'There are no areas with active stations.')] }),
        },
        ...(multiPrefectureRows.length
          ? [
              {
                heading: t('広域エリア別のランキング', 'Rankings by multi-prefecture area'),
                table: {
                  headers: [t('エリア名', 'Area'), t('対象の都道府県', 'Prefectures covered')],
                  rows: multiPrefectureRows,
                },
              },
            ]
          : []),
      ],
    };
  }
  return {
    title: area[lang] + t('の' + hours + '時間降雪量ランキング', ' ' + hours + '-hour snowfall ranking'),
    description,
    dataset: schema([hours + '-hour snowfall'], area[lang], result.observedAt),
    dataView: {
      facts: [
        observed,
        ...(members ? [{ label: t('対象の都道府県', 'Prefectures covered'), value: members }] : []),
        {
          label: t('表示地点数', 'Stations shown'),
          value: t(result.rows.length + '地点（上限' + limit + '件）', result.rows.length + ' (limit ' + limit + ')'),
        },
      ],
      navigation: [
        ...(area.id
          ? [
              link(t('観測所別', 'By station'), href('/regions/' + area.id)),
              { ...link(t('降雪量順', 'By snowfall'), href(resultPath) + url.search), current: true },
            ]
          : []),
        chooseArea,
        ...snowfallHours.map((period) => ({
          ...link(
            t(period + '時間', period + 'h'),
            href(snowfallRankingPath(period, area.id)) + (limit === defaultResultLimit ? '' : '?limit=' + limit),
          ),
          current: period === hours,
        })),
        timeWindowLink,
      ],
    },
    sections: [
      {
        ...ranked,
        controls: [...new Set([...resultLimitChoices, limit])]
          .sort((a, b) => a - b)
          .map((n) => ({
            ...link(t(n + '件', String(n)), href(resultPath) + (n === defaultResultLimit ? '' : '?limit=' + n)),
            current: n === limit,
          })),
      },
    ],
  };
}
