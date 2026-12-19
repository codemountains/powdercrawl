import { DAY, HOUR, jstDayStart, jma as source } from '../jma/source.ts';
import type { StationRecord } from '../stations/master.ts';
import { historySpan, integer, type QueryContext } from './context.ts';
import { type DailyRow, dailyHistoryDefaultDays, dailyHistoryLimitDays, dailyObservation, jstDate } from './daily.ts';
import { defaultHistoryHours, defaultStatisticsHours } from './defaults.ts';
import { citationUrl } from './discovery.ts';
import {
  expectedObservationHour,
  formatJstHour,
  historyLimitHours,
  parseJstHour,
  retainedAfter,
} from './hourly-time.ts';
import { dailyPrecipitation, hourlyPrecipitation, type PrecipitationRow } from './precipitation.ts';
import {
  hourlySnowfall,
  type ObservedRow,
  observation,
  observedColumns,
  type SnowfallRow,
  snowfallColumns,
  stamp,
} from './readings.ts';
import { dayExtremes, hourlyWeather, latestWeatherHour, snowExtremeCells, type WeatherRow } from './weather.ts';

export interface HistoryRange {
  /** Whole JST hours (YYYY-MM-DDTHH:00). Rows exclude the from hour and include the to hour. */
  from?: string;
  to?: string;
}

/**
 * Hourly rows for one station. Without from, the rows count hours back from to, or from the latest
 * history hour. The bounds match get_snowfall_totals, so the rows' snowfall1h add up to its total.
 */
export async function history(q: QueryContext, id: string, hours?: number, range: HistoryRange = {}) {
  if (range.from !== undefined && hours !== undefined) throw new RangeError('Use from_jst or hours, not both.');
  if (hours !== undefined) integer(hours, 1, historyLimitHours, 'hours');
  const start = range.from === undefined ? null : parseJstHour(range.from);
  const end = range.to === undefined ? null : parseJstHour(range.to);
  const expected = expectedObservationHour(q.now);
  const cutoff = retainedAfter(q.now);
  const counted = hours ?? defaultHistoryHours;
  // A range that fails a check below reads no rows, because it then starts after it ends.
  const earliest = Math.max(
    start === null ? (end ?? expected) - (counted - 1) * HOUR : start + HOUR,
    Math.floor(cutoff) + 1,
  );
  const latest = end ?? q.now;
  const observesWeather = `(instr(elements,'"temperature"')>0 OR instr(elements,'"wind"')>0)`;
  const group = (condition: string) => `(SELECT substr(id,1,2) FROM stations WHERE id=?1 AND ${condition})`;
  const stationCells = `json_extract(readings,'$."' || ?1 || '"')`;
  const groupedRows = (table: string, condition: string) =>
    q.db
      .prepare(`SELECT observed_at,${stationCells} AS cells,fetched_at,published_at
    FROM ${table} WHERE station_group=${group(condition)} AND observed_at BETWEEN ?2 AND ?3 AND cells IS NOT NULL`)
      .bind(id, earliest, latest);
  const result = await q.db.batch([
    q.db
      .prepare(`WITH ${historySpan} SELECT s.*, (SELECT first_hour FROM weather_start WHERE id=1) AS weather_start_hour,
      max(span.end_hour, CASE WHEN ${observesWeather}
      THEN coalesce(${latestWeatherHour},span.end_hour) ELSE span.end_hour END) AS end_hour
      FROM stations s CROSS JOIN span WHERE s.id=?4 AND s.is_active=1`)
      .bind(cutoff, q.now, expected, id),
    q.db
      .prepare(`SELECT ${observedColumns},json_extract(o.extras,'$.preall') AS cells,
      ${snowExtremeCells} AS extrema FROM observations o
      WHERE o.station_id=? AND o.observed_at BETWEEN ? AND ?`)
      .bind(id, earliest, latest),
    q.db
      .prepare(`SELECT f.observed_at, ${snowfallColumns} FROM hourly_snowfall f
      WHERE f.station_id=? AND f.observed_at BETWEEN ? AND ?`)
      .bind(id, earliest, latest),
    groupedRows('hourly_precipitation', `snow_id IS NULL AND instr(elements,'"precipitation"')>0`),
    groupedRows('hourly_weather', observesWeather),
    groupedRows('hourly_weather_extremes', 'snow_id IS NULL AND ' + observesWeather),
  ]);
  q.record('history', result);
  const [header] = result[0].results as (StationRecord & { end_hour: number; weather_start_hour: number })[];
  if (!header) return null;
  const endAt = end ?? header.end_hour;
  if (end !== null && end > header.end_hour) {
    throw new RangeError(
      `Hourly history runs through ${formatJstHour(header.end_hour)} JST. Use that hour or earlier for to_jst, or omit to_jst.`,
    );
  }
  if (start !== null && start >= endAt) {
    throw new RangeError(
      end === null
        ? `Use a from_jst before the latest history hour, ${formatJstHour(endAt)} JST.`
        : 'Use a from_jst before to_jst.',
    );
  }
  const rowCount = start === null ? counted : (endAt - start) / HOUR;
  // A requested period returns every one of its hours, so its citation URL opens the same rows.
  // Only the default window, which ends at the latest hour, skips hours already deleted.
  if ((start !== null || end !== null) && endAt - (rowCount - 1) * HOUR <= cutoff) {
    throw new RangeError(
      `Use a period within the last ${historyLimitHours} hours: from_jst ${formatJstHour(Math.floor(cutoff / HOUR) * HOUR)} JST or later.`,
    );
  }
  const spanMs = (rowCount - 1) * HOUR;
  const station = q.station(header);
  const onlyWeather = !station.elements.includes('snow_depth') && !station.elements.includes('precipitation');
  const csvRows = result[1].results as (ObservedRow & PrecipitationRow & { extrema: string | null })[];
  const snowfallRows = result[2].results as (SnowfallRow & { observed_at: number })[];
  const rainRows = result[3].results as (PrecipitationRow & { observed_at: number })[];
  const rainByHour = new Map(rainRows.map((row) => [row.observed_at, row]));
  const csvByHour = new Map(csvRows.map((row) => [row.observed_at, row]));
  const snowfallByHour = new Map(snowfallRows.map((row) => [row.observed_at, row]));
  const weatherByHour = new Map((result[4].results as WeatherRow[]).map((row) => [row.observed_at, row]));
  const extremesByHour = new Map((result[5].results as WeatherRow[]).map((row) => [row.observed_at, row]));
  const observations = [];
  let firstAvailable: number | undefined;
  let lastAvailable: number | undefined;
  for (let hour = endAt - spanMs; hour <= endAt; hour += HOUR) {
    if (hour <= cutoff) continue;
    const csv = csvByHour.get(hour);
    const snowfall = snowfallByHour.get(hour);
    const rain = rainByHour.get(hour);
    const hourly = weatherByHour.get(hour);
    const extrema = extremesByHour.get(hour);
    const collectingWeather = hour >= header.weather_start_hour;
    const weather = hourly || collectingWeather ? hourlyWeather(station, q.lang, hourly, hour) : undefined;
    const extremeCells = csv?.extrema ?? extrema?.cells;
    const extremes =
      extremeCells || collectingWeather || header.snow_id !== null
        ? dayExtremes(station, extremeCells, hour)
        : undefined;
    const current = observation(csv, hour);
    const otherSource = onlyWeather ? hourly : rain;
    observations.push({
      ...current,
      fetchedAt: current.fetchedAt ?? stamp(otherSource?.fetched_at),
      publishedAt: current.publishedAt ?? stamp(otherSource?.published_at),
      snowfall1h: hourlySnowfall(snowfall, hour),
      ...hourlyPrecipitation(csv?.cells ?? rain?.cells, hour),
      ...(weather && { weather }),
      ...(extremes && { dayExtremes: extremes }),
    });
    if (csv || snowfall || rain || hourly || extrema) {
      firstAvailable ??= hour;
      lastAvailable = hour;
    }
  }
  const ranged = start !== null || end !== null;
  return {
    station,
    hours: rowCount,
    start: new Date(endAt - rowCount * HOUR).toISOString(),
    end: new Date(endAt).toISOString(),
    observations,
    availableFrom: stamp(firstAvailable),
    availableTo: stamp(lastAvailable),
    source,
    url: ranged
      ? citationUrl(station.url + '/hourly', {
          from_jst: formatJstHour(endAt - rowCount * HOUR),
          to_jst: formatJstHour(endAt),
        })
      : station.url + '/hourly' + (rowCount === defaultHistoryHours ? '' : '?hours=' + rowCount),
  };
}

export async function dailyHistory(q: QueryContext, id: string, days = dailyHistoryDefaultDays) {
  integer(days, 1, dailyHistoryLimitDays, 'days');
  const end = jstDayStart(q.now) - DAY;
  const start = end - (days - 1) * DAY;
  const result = await q.db.batch([
    q.db
      .prepare(`SELECT s.*,d.* FROM stations s LEFT JOIN daily_observations d
      ON d.station_id=s.id AND d.day BETWEEN ?2 AND ?3 WHERE s.id=?1 AND s.is_active=1`)
      .bind(id, start, end),
    q.db
      .prepare(`SELECT day,json_extract(readings,'$."' || ?1 || '"') AS cells,fetched_at,published_at
      FROM daily_precipitation WHERE station_group=substr(?1,1,2) AND day BETWEEN ?2 AND ?3
      AND cells IS NOT NULL`)
      .bind(id, start, end),
  ]);
  q.record('dailyHistory', result);
  const rows = result[0].results as (StationRecord & DailyRow)[];
  if (!rows.length) return null;
  const station = q.station(rows[0]);
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const rainRows = result[1].results as (PrecipitationRow & { day: number })[];
  const rainByDay = new Map(rainRows.map((row) => [row.day, row]));
  const observations = [];
  let first = null;
  let last = null;
  for (let day = start; day <= end; day += DAY) {
    const snow = byDay.get(day);
    const rain = rainByDay.get(day);
    const row = dailyObservation(snow, day);
    const precipitationTotal = dailyPrecipitation(rain, day);
    observations.push({
      ...row,
      fetchedAt: station.elements.includes('snow_depth') ? row.fetchedAt : precipitationTotal.fetchedAt,
      publishedAt: station.elements.includes('snow_depth') ? row.publishedAt : precipitationTotal.publishedAt,
      precipitationTotal,
    });
    if (snow || rain) {
      first ??= day;
      last = day;
    }
  }
  return {
    station,
    interval: 'daily' as const,
    days,
    observations,
    availableFrom: first === null ? null : jstDate(first),
    availableTo: last === null ? null : jstDate(last),
    source,
    url: station.url + '/daily' + (days === dailyHistoryDefaultDays ? '' : '?days=' + days),
  };
}

export async function statistics(q: QueryContext, id: string, hours = defaultStatisticsHours) {
  integer(hours, 1, historyLimitHours, 'hours');
  type StatisticsRow = StationRecord & {
    end_hour: number;
    minimum: number | null;
    maximum: number | null;
    mean: number | null;
    valid_count: number;
    quasi_normal: number;
    last_valid: number | null;
  };
  const [row] = await q.read<StatisticsRow>(
    'statistics',
    `WITH ${historySpan}
    SELECT s.*,span.end_hour,min(o.snow_depth) AS minimum,max(o.snow_depth) AS maximum,avg(o.snow_depth) AS mean,
      count(o.snow_depth) AS valid_count,count(CASE WHEN o.snow_depth_quality=5 THEN 1 END) AS quasi_normal,
      max(o.observed_at) AS last_valid
    FROM stations s CROSS JOIN span LEFT JOIN observations o ON o.station_id=s.id
      AND o.observed_at BETWEEN span.end_hour-?4 AND span.end_hour AND o.observed_at>?1
      AND o.snow_depth_status='observed' AND o.snow_depth_quality IN (8,5) AND o.snow_depth IS NOT NULL
    WHERE s.is_active=1 AND s.snow_id IS NOT NULL AND s.id=?5 GROUP BY s.id`,
    [retainedAfter(q.now), q.now, expectedObservationHour(q.now), (hours - 1) * HOUR, id],
  );
  if (!row) return null;
  const station = q.station(row);
  return {
    station,
    hours,
    start: new Date(row.end_hour - (hours - 1) * HOUR).toISOString(),
    end: new Date(row.end_hour).toISOString(),
    unit: 'cm' as const,
    snowDepth: {
      min: row.minimum,
      max: row.maximum,
      mean: row.mean,
      validCount: row.valid_count,
      expectedCount: hours,
      coverage: row.valid_count / hours,
      quasiNormalCount: row.quasi_normal,
    },
    lastValidObservedAt: stamp(row.last_valid),
    source,
    url: citationUrl(station.url + '/statistics', { hours: hours === defaultStatisticsHours ? undefined : hours }),
    historyUrl: citationUrl(station.url + '/hourly', { hours: hours === defaultHistoryHours ? undefined : hours }),
  };
}
