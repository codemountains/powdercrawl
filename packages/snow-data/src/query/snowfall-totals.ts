import { amedas as source } from '../jma/hourly-snowfall.ts';
import { HOUR } from '../jma/source.ts';
import type { StationRecord } from '../stations/master.ts';
import { areaFilter, areaId, integer, latestSnowfallHour, type QueryContext } from './context.ts';
import {
  defaultResultLimit,
  maxCompareStations,
  maxResultLimit,
  maxSnowfallTotalHours,
  overnightStartHourJst,
} from './defaults.ts';
import { citationUrl } from './discovery.ts';
import {
  expectedObservationHour,
  formatJstHour,
  historyLimitHours,
  jstTimestamp,
  latestJstHourBefore,
  parseJstHour,
  retainedAfter,
} from './hourly-time.ts';
import { stamp } from './readings.ts';
import { omittedTies, tiedRanks } from './snapshots.ts';

export interface SnowfallTotalsOptions {
  /** Compares these stations instead of ranking an area. */
  stationIds?: string[];
  region?: string;
  /** Whole JST hours, as parseJstHour reads them. A total excludes the start hour and includes the end hour. */
  from?: string;
  to?: string;
  limit?: number;
}

/** A valid request cannot be answered yet. A place comparison can still show other data. */
export class UnpublishedSnowfallError extends RangeError {}

function validatePeriod(start: number, end: number | null, retained: number) {
  if (end !== null && start >= end) throw new RangeError('Use a from_jst before to_jst.');
  if (end !== null && end - start > maxSnowfallTotalHours * HOUR) {
    throw new RangeError(`Use a period of at most ${maxSnowfallTotalHours} hours.`);
  }
  if (start + HOUR <= retained) throw new RangeError(`Use a period within the last ${historyLimitHours} hours.`);
}

export function snowfallWindow(now: number, from?: string, to?: string) {
  const start = from === undefined ? null : parseJstHour(from);
  const end = to === undefined ? null : parseJstHour(to);
  const retained = retainedAfter(now);
  // Check fixed bounds even if the requested end has not been published yet.
  const first = start ?? (end === null ? null : latestJstHourBefore(end, overnightStartHourJst));
  if (start !== null && start > now) throw new RangeError('Use a start hour no later than the current JST hour.');
  if (first !== null) validatePeriod(first, end, retained);
  return { start, end, retained };
}

type HourReadings = Record<string, [value: number | null, quality: number | null, state: string]>;

interface PeriodRow {
  latest: number | null;
  end_at: number;
  observed_at: number | null;
  readings: string | null;
}

/**
 * Totals each station's 1-hour snowfall over a period of whole hours. A station has a total only
 * when every hour has a numeric reading with AQC 0 or 1, and only stations with a total are ranked.
 */
export async function snowfallTotals(q: QueryContext, options: SnowfallTotalsOptions = {}) {
  const { stationIds, region, from, to, limit } = options;
  if (stationIds) {
    if (region !== undefined || limit !== undefined) throw new RangeError('Use station_ids without region or limit.');
    integer(stationIds.length, 1, maxCompareStations, 'station count');
    if (new Set(stationIds).size !== stationIds.length || stationIds.some((id) => !/^\d{5}$/.test(id))) {
      throw new RangeError('Station IDs must be distinct five-digit numbers');
    }
  } else integer(limit ?? defaultResultLimit, 1, maxResultLimit, 'limit');
  const { start, end, retained } = snowfallWindow(q.now, from, to);
  const area = stationIds ? undefined : areaId(region);
  const filter = stationIds
    ? { sql: ` AND s.id IN (${stationIds.map((_, index) => '?' + (index + 1)).join(',')})`, params: stationIds }
    : areaFilter(area, 1);
  const result = await q.db.batch([
    q.db
      .prepare(`WITH latest(at) AS (SELECT ${latestSnowfallHour}),
      period AS (SELECT at AS latest, coalesce(?3, at, ?4) AS end_at FROM latest),
      checked AS (SELECT *, iif(end_at <= latest AND (?5 IS NULL OR end_at - ?5 BETWEEN ${HOUR}
        AND ${maxSnowfallTotalHours * HOUR} AND ?5 + ${HOUR} > ?1), coalesce(?5, end_at - ${maxSnowfallTotalHours * HOUR}),
        end_at) AS read_after FROM period)
      SELECT c.latest, c.end_at, i.observed_at, i.readings FROM checked c
      LEFT JOIN hourly_snowfall_ingests i ON i.observed_at > c.read_after AND i.observed_at <= c.end_at
        AND i.digest IS NOT NULL`)
      .bind(retained, q.now, end, expectedObservationHour(q.now), start),
    q.db
      .prepare(`SELECT s.id,s.elements,s.name,s.name_en,s.kana,s.address,s.sensor_sites,s.latitude,s.longitude,
      s.elevation,s.prefecture_id,s.region_id FROM stations s
      WHERE s.is_active=1 AND s.snow_id IS NOT NULL${filter.sql} ORDER BY s.id`)
      .bind(...filter.params),
  ]);
  q.record('snowfallTotals', result);
  const hours = result[0].results as PeriodRow[];
  const { latest, end_at: endAt } = hours[0];
  const startAt = start ?? latestJstHourBefore(endAt, overnightStartHourJst);
  if (end !== null && (latest === null || end > latest)) {
    throw new UnpublishedSnowfallError(
      latest === null
        ? `No hourly snowfall was published in the last ${historyLimitHours} hours.`
        : `Hourly snowfall is published through ${formatJstHour(latest)} JST. Use that hour or earlier for to_jst, or omit to_jst.`,
    );
  }
  if (end === null) {
    if (startAt >= endAt) {
      throw new UnpublishedSnowfallError(
        `Use a from_jst before the latest published hour, ${formatJstHour(endAt)} JST.`,
      );
    }
    validatePeriod(startAt, endAt, retained);
  }

  const published = new Map<number, HourReadings>();
  for (const row of hours) {
    if (row.observed_at !== null && row.observed_at > startAt && row.readings !== null) {
      published.set(row.observed_at, JSON.parse(row.readings));
    }
  }
  const expectedCount = (endAt - startAt) / HOUR;
  const unpublishedHours: string[] = [];
  for (let hour = startAt + HOUR; hour <= endAt; hour += HOUR) {
    if (!published.has(hour)) unpublishedHours.push(jstTimestamp(hour));
  }
  const stations = result[1].results as StationRecord[];
  const totals = stations.map((row) => {
    let validCount = 0;
    let quasiNormalCount = 0;
    let sum = 0;
    for (const readings of published.values()) {
      const [value, quality, state] = readings[row.id] ?? [null, null, 'missing'];
      if (state !== 'observed' || value === null || (quality !== 0 && quality !== 1)) continue;
      validCount++;
      sum += value;
      if (quality === 1) quasiNormalCount++;
    }
    const value = validCount === expectedCount ? sum : null;
    return { row, snowfall: { value, validCount, expectedCount, quasiNormalCount } };
  });
  const complete = totals
    .filter((total) => total.snowfall.value !== null)
    .sort((a, b) => b.snowfall.value! - a.snowfall.value! || a.row.id.localeCompare(b.row.id));
  const ranks = tiedRanks(complete, (total) => total.snowfall.value!);
  const output = (total: (typeof totals)[number], rank: number | null) => ({
    rank,
    station: q.station(total.row),
    snowfall: total.snowfall,
  });
  const byId = new Map(totals.map((total) => [total.row.id, total]));
  const shown = stationIds ? complete.length : (limit ?? defaultResultLimit);
  const ranked = complete.slice(0, shown).map((total, index) => output(total, ranks[index]));
  const rows = stationIds
    ? [
        ...ranked,
        ...stationIds.flatMap((id) => {
          const total = byId.get(id);
          return total && total.snowfall.value === null ? [output(total, null)] : [];
        }),
      ]
    : ranked;
  return {
    start: jstTimestamp(startAt),
    end: jstTimestamp(endAt),
    hours: expectedCount,
    latestPublishedAt: stamp(latest),
    unpublishedHours,
    unit: 'cm' as const,
    rows,
    total: stations.length,
    eligible: complete.length,
    excluded: stations.length - complete.length,
    omittedTiedStations: omittedTies(ranks, shown),
    ...(stationIds && { missingStationIds: stationIds.filter((id) => !byId.has(id)) }),
    source,
    url: citationUrl(q.base + '/observations/snowfall-totals', {
      from_jst: formatJstHour(startAt),
      to_jst: formatJstHour(endAt),
      station_ids: stationIds?.join(','),
      region: area,
      limit: limit === defaultResultLimit ? undefined : limit,
    }),
  };
}
