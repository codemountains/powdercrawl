import { type SnowfallHours, snowfallOffset } from '../jma/snowfall-periods.ts';
import { jma as source } from '../jma/source.ts';
import { areaByName } from '../stations/regions.ts';
import { areaFilter, areaId, integer, type QueryContext, reference } from './context.ts';
import {
  defaultResultLimit,
  defaultSnowfallHours,
  maxCompareStations,
  maxResultLimit,
  minCompareStations,
} from './defaults.ts';
import { citationUrl, type ObservationFilters, validateBounds, within } from './discovery.ts';
import { comparisonCutoff, retainedAfter } from './hourly-time.ts';
import { hourlyPrecipitation } from './precipitation.ts';
import {
  type Joined,
  observation,
  observedColumns,
  officialSnowfall,
  type PeriodRow,
  periodState,
  stamp,
  usableValue,
} from './readings.ts';

export async function regionObservations(q: QueryContext, id: string) {
  const area = areaByName(id);
  if (!area) return null;
  const filter = areaFilter(area.id, 3);
  const rows = await q.read<
    Joined & { rain_cells: string | null; rain_fetched_at: number | null; rain_published_at: number | null }
  >(
    'region',
    `${reference}
    SELECT s.*, ${observedColumns},ref.hour,
      coalesce(json_extract(o.extras,'$.preall'), json_extract(p.readings,'$."' || s.id || '"')) AS rain_cells,
      p.fetched_at AS rain_fetched_at,p.published_at AS rain_published_at FROM stations s CROSS JOIN ref
    LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=ref.hour
    LEFT JOIN hourly_precipitation p ON p.station_group=substr(s.id,1,2) AND p.observed_at=ref.hour AND o.observed_at IS NULL
    WHERE s.is_active=1${filter.sql} ORDER BY s.id`,
    [retainedAfter(q.now), q.now, ...filter.params],
  );
  if (!rows.length) return null;
  const stations = rows.map((row) => {
    const current = observation(row, row.hour);
    if (row.observed_at === null && row.rain_cells !== null) {
      current.fetchedAt = stamp(row.rain_fetched_at);
      current.publishedAt = stamp(row.rain_published_at);
    }
    const rain = hourlyPrecipitation(row.rain_cells, row.hour);
    return {
      station: q.station(row),
      observation: { ...current, precipitation24h: rain.precipitationPeriods.find((p) => p.hours === 24)! },
    };
  });
  return { stations, observedAt: stamp(rows[0].hour), name: area[q.lang], source, url: q.base + '/regions/' + area.id };
}

function snapshot(
  q: QueryContext,
  operation: string,
  hours: SnowfallHours,
  filter: { sql: string; params: readonly string[] },
) {
  const offset = snowfallOffset(hours);
  const columns =
    hours === 24
      ? 'o.snowfall_24h AS period_value,o.snowfall_24h_quality AS period_quality'
      : `json_extract(o.extras,'$.sndall[${offset}]') AS period_value,
     json_extract(o.extras,'$.sndall[${offset + 1}]') AS period_quality`;
  return q.read<PeriodRow>(
    operation,
    `${reference}
    SELECT s.id,s.elements,s.name,s.name_en,s.kana,s.address,s.latitude,s.longitude,s.elevation,
      s.prefecture_id,s.region_id,${observedColumns},${columns},(SELECT hour FROM ref) AS hour
    FROM stations s LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=(SELECT hour FROM ref)
    WHERE s.is_active=1 AND s.snow_id IS NOT NULL${filter.sql}`,
    [retainedAfter(q.now), q.now, ...filter.params],
  );
}

function periodObservation(q: QueryContext, row: PeriodRow, hours: SnowfallHours) {
  const snowfall = officialSnowfall(row, hours, row.hour, row.period_value, row.period_quality);
  return { station: q.station(row), observation: observation(row, row.hour), snowfall };
}

export async function stationSnapshots(
  q: QueryContext,
  operation: 'compare' | 'nearbySnow',
  stationIds: string[],
  hours: SnowfallHours,
) {
  // Bind the list once so a full nearby page still has room for both time bounds.
  const rows = await snapshot(q, operation, hours, {
    sql: ' AND s.id IN (SELECT value FROM json_each(?3))',
    params: [JSON.stringify(stationIds)],
  });
  return new Map(rows.map((row) => [row.id, periodObservation(q, row, hours)]));
}

export async function compare(q: QueryContext, stationIds: string[], hours: SnowfallHours = defaultSnowfallHours) {
  integer(stationIds.length, minCompareStations, maxCompareStations, 'station count');
  if (new Set(stationIds).size !== stationIds.length || stationIds.some((id) => !/^\d{5}$/.test(id))) {
    throw new RangeError('Station IDs must be distinct five-digit numbers');
  }
  const byId = await stationSnapshots(q, 'compare', stationIds, hours);
  const ordered = stationIds.flatMap((id) => byId.get(id) ?? []);
  const url = citationUrl(q.base + '/stations/compare', {
    station_ids: stationIds.join(','),
    period_hours: hours === defaultSnowfallHours ? undefined : hours,
  });
  return {
    rows: ordered,
    missingStationIds: stationIds.filter((id) => !byId.has(id)),
    observedAt: ordered[0]?.observation.observedAt ?? null,
    hours,
    source,
    url,
  };
}

export async function searchObservations(q: QueryContext, filters: ObservationFilters = {}) {
  const {
    hours = defaultSnowfallHours,
    region,
    sort = 'snowfall',
    order = 'desc',
    limit = defaultResultLimit,
    minElevation,
    maxElevation,
    minSnowDepth,
    maxSnowDepth,
    minSnowfall,
    maxSnowfall,
  } = filters;
  integer(limit, 1, maxResultLimit, 'limit');
  validateBounds('elevation', minElevation, maxElevation);
  validateBounds('snow depth', minSnowDepth, maxSnowDepth, 0);
  validateBounds('snowfall', minSnowfall, maxSnowfall, 0);
  if (!['snowfall', 'snow_depth'].includes(sort) || !['asc', 'desc'].includes(order))
    throw new RangeError('Invalid ordering');
  const id = areaId(region);
  const rows = await snapshot(q, 'searchObservations', hours, areaFilter(id, 3));
  const hour = rows[0]?.hour ?? null;
  const requiresSnowfall = sort === 'snowfall' || minSnowfall !== undefined || maxSnowfall !== undefined;
  const requiresDepth = sort === 'snow_depth' || minSnowDepth !== undefined || maxSnowDepth !== undefined;
  const candidates =
    hour === null || hour < comparisonCutoff(q.now)
      ? []
      : rows.filter((row) => {
          if (!within(row.elevation, minElevation, maxElevation)) return false;
          if (
            requiresDepth &&
            (!usableValue(row.snow_depth, row.snow_depth_status, row.snow_depth_quality) ||
              !within(row.snow_depth, minSnowDepth, maxSnowDepth))
          )
            return false;
          if (requiresSnowfall) {
            const state = periodState(row, hours, row.period_value, row.period_quality);
            if (
              !usableValue(row.period_value, state, row.period_quality) ||
              !within(row.period_value, minSnowfall, maxSnowfall)
            )
              return false;
          }
          return true;
        });
  const key = sort === 'snowfall' ? 'period_value' : 'snow_depth';
  const direction = order === 'desc' ? -1 : 1;
  candidates.sort((a, b) => direction * (a[key]! - b[key]!) || a.id.localeCompare(b.id));
  const url = citationUrl(q.base + '/observations/search', {
    region: id,
    period_hours: hours === defaultSnowfallHours ? undefined : hours,
    min_elevation: minElevation,
    max_elevation: maxElevation,
    min_snow_depth: minSnowDepth,
    max_snow_depth: maxSnowDepth,
    min_snowfall: minSnowfall,
    max_snowfall: maxSnowfall,
    sort: sort === 'snowfall' ? undefined : sort,
    order: order === 'desc' ? undefined : order,
    limit: limit === defaultResultLimit ? undefined : limit,
  });
  return {
    rows: candidates.slice(0, limit).map((row) => periodObservation(q, row, hours)),
    observedAt: stamp(hour),
    hours,
    total: candidates.length,
    source,
    url,
  };
}

/** Ranks rows already sorted by value. Equal values share a rank, and the next rank skips past them. */
export function tiedRanks<T>(rows: readonly T[], value: (row: T) => number) {
  let rank = 0;
  return rows.map((row, index) => {
    if (index === 0 || value(row) !== value(rows[index - 1])) rank = index + 1;
    return rank;
  });
}

/**
 * Counts the rows after the first `shown` that share the last shown rank, so a ranking that a limit cuts
 * in the middle of a tie says how many tied stations it leaves out.
 */
export function omittedTies(ranks: readonly number[], shown: number) {
  return ranks.slice(shown).filter((rank) => rank === ranks[shown - 1]).length;
}

export async function rankings(
  q: QueryContext,
  {
    region,
    limit = defaultResultLimit,
    hours = defaultSnowfallHours,
  }: {
    region?: string;
    limit?: number;
    hours?: SnowfallHours;
  } = {},
) {
  integer(limit, 1, maxResultLimit, 'limit');
  const id = areaId(region);
  const rows = await snapshot(q, 'rankings', hours, areaFilter(id, 3));
  const total = rows.length;
  const hour = rows[0]?.hour ?? null;
  const candidates =
    hour === null || hour < comparisonCutoff(q.now)
      ? []
      : rows
          .filter((row) =>
            usableValue(
              row.period_value,
              periodState(row, hours, row.period_value, row.period_quality),
              row.period_quality,
            ),
          )
          .sort((a, b) => b.period_value! - a.period_value! || a.id.localeCompare(b.id));
  const eligible = candidates.length;
  const path = q.base + (id ? '/regions/' + id : '') + '/rankings/snowfall/' + hours + 'h';
  const ranks = tiedRanks(candidates, (row) => row.period_value!);
  return {
    rows: candidates.slice(0, limit).map((row, index) => {
      const { station, observation, snowfall: reading } = periodObservation(q, row, hours);
      return { rank: ranks[index], station, observation, reading };
    }),
    observedAt: stamp(hour),
    hours,
    total,
    excluded: total - eligible,
    eligible,
    omittedTiedStations: omittedTies(ranks, limit),
    source,
    url: citationUrl(path, { limit: limit === defaultResultLimit ? undefined : limit }),
  };
}
