import { snowfallHours, snowfallOffset } from '../jma/snowfall-periods.ts';
import { HOUR, jma as source } from '../jma/source.ts';
import { latestSnowfallHour, type QueryContext, reference } from './context.ts';
import { retainedAfter } from './hourly-time.ts';
import { hourlyPrecipitation } from './precipitation.ts';
import {
  hourlySnowfall,
  type Joined,
  type LatestRow,
  type Metric,
  observation,
  observedColumns,
  officialSnowfall,
  type SnowfallRow,
  snowfallColumns,
  stamp,
  usableValue,
} from './readings.ts';
import { type SeasonSnowfallRow, seasonSnowfall, seasonSnowfallSql } from './season.ts';
import { dayExtremes, hourlyWeather, latestWeatherHour, snowExtremeCells, type WeatherRow } from './weather.ts';

export const snowDepthChangeHours = [72, 168] as const;

function depthChange(
  start: Metric,
  end: Metric,
  retained: boolean,
): { value: number | null; zeroAssumedAt: 'start' | 'end' | null } {
  const from = start.value;
  const to = end.value;
  const validStart = usableValue(from, start.state, start.quality);
  const validEnd = usableValue(to, end.state, end.quality);
  if (validStart && validEnd) return { value: to - from, zeroAssumedAt: null };
  if (retained && missingDepth(start) && validEnd) {
    return { value: to, zeroAssumedAt: 'start' };
  }
  if (retained && missingDepth(end) && validStart) {
    return { value: 0 - from, zeroAssumedAt: 'end' };
  }
  return { value: null, zeroAssumedAt: null };
}

function missingDepth(reading: Metric) {
  return reading.state === 'missing' && reading.value === null;
}

function observedDepthSpan(rows: Joined[], startHour: number) {
  const valid = (row: Joined) =>
    row.observed_at !== null &&
    row.observed_at >= startHour &&
    usableValue(row.snow_depth, row.snow_depth_status, row.snow_depth_quality);
  // The range query returns one row per observed hour in ascending order.
  const first = rows.find(valid);
  const last = rows.findLast(valid);
  if (!first || !last || first === last) return null;
  const point = (row: Joined) => ({
    observedAt: new Date(row.observed_at!).toISOString(),
    snowDepth: observation(row, row.observed_at).snowDepth,
  });
  return { value: last.snow_depth! - first.snow_depth!, start: point(first), end: point(last) };
}

type LatestStationRow = LatestRow & { extrema: string | null };

/**
 * Reads the station rows and the readings at their reference hour in one D1 batch: one round trip,
 * and a concurrent publication cannot split the response. The reading queries recompute the
 * reference hour instead of waiting for the station rows, and run whether or not the station
 * has those readings. With span, the rows cover the whole 7-day window instead of its endpoints.
 */
async function latestSnapshot(q: QueryContext, id: string, span: boolean) {
  const cutoff = retainedAfter(q.now);
  const latestColumns = `${observedColumns},ref.hour,
    CASE WHEN o.observed_at=ref.hour THEN ${snowExtremeCells} END AS extrema,
    CASE WHEN o.observed_at=ref.hour THEN json_extract(o.extras,'$.sndall') END AS snowfall_cells,
    coalesce(CASE WHEN o.observed_at=ref.hour THEN json_extract(o.extras,'$.preall') END,
      json_extract(p.readings,'$."' || s.id || '"')) AS rain_cells,
    p.fetched_at AS rain_fetched_at,p.published_at AS rain_published_at`;
  const rainJoin = `LEFT JOIN hourly_precipitation p ON p.station_group=substr(s.id,1,2)
    AND p.observed_at=ref.hour AND (o.observed_at IS NULL OR o.observed_at=ref.hour)`;
  const station = 'WHERE s.is_active=1 AND s.id=?3';
  const rows = span
    ? q.db
        .prepare(`${reference}
    SELECT s.*, ${latestColumns} FROM stations s CROSS JOIN ref
    LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at BETWEEN ref.hour-?4 AND ref.hour
      AND o.observed_at>?1
    ${rainJoin}
    ${station} ORDER BY o.observed_at`)
        .bind(cutoff, q.now, id, Math.max(...snowDepthChangeHours) * HOUR)
    : q.db
        .prepare(`${reference}, offsets(ms) AS (VALUES (0),(?4),(?5))
    SELECT s.*, ${latestColumns} FROM stations s CROSS JOIN ref CROSS JOIN offsets
    LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=ref.hour-offsets.ms AND o.observed_at>?1
    ${rainJoin}
    ${station}`)
        .bind(cutoff, q.now, id, ...snowDepthChangeHours.map((hours) => hours * HOUR));
  const result = await q.db.batch([
    rows,
    // Snow stations carry their day extremes in the observation row instead.
    q.db
      .prepare(`${reference}, target AS (SELECT ${latestWeatherHour} AS hour)
      SELECT target.hour AS observed_at, json_extract(w.readings,'$."' || ?3 || '"') AS cells,
        w.fetched_at, w.published_at, json_extract(e.readings,'$."' || ?3 || '"') AS extrema
      FROM target LEFT JOIN hourly_weather w ON w.station_group=substr(?3,1,2) AND w.observed_at=target.hour
      LEFT JOIN hourly_weather_extremes e ON (SELECT snow_id IS NULL FROM stations WHERE id=?3)
        AND e.station_group=substr(?3,1,2) AND e.observed_at=(SELECT hour FROM ref)`)
      .bind(cutoff, q.now, id),
    // The AMeDAS map can publish before the CSV. Keep the CSV comparison times intact
    // and never carry a previous hour's snowfall into a newer CSV observation.
    q.db
      .prepare(`${reference},
      target AS (SELECT max(hour) AS hour FROM (SELECT ${latestSnowfallHour} AS hour UNION ALL SELECT hour FROM ref))
      SELECT target.hour, ${snowfallColumns} FROM target LEFT JOIN hourly_snowfall f
      ON f.station_id=?3 AND f.observed_at=target.hour`)
      .bind(cutoff, q.now, id),
    q.db.prepare(seasonSnowfallSql).bind(id),
  ]);
  q.record('latest', result);
  return {
    rows: result[0].results as LatestStationRow[],
    weather: result[1].results[0] as (WeatherRow & { extrema: string | null }) | undefined,
    snowfall: result[2].results[0] as (SnowfallRow & { hour: number | null }) | undefined,
    season: result[3].results[0] as SeasonSnowfallRow | undefined,
  };
}

async function latestReadings(q: QueryContext, id: string) {
  const snapshot = await latestSnapshot(q, id, false);
  const { rows } = snapshot;
  const endHour = rows[0]?.hour;
  if (endHour == null || rows[0].snow_id === null) return snapshot;
  const cutoff = retainedAfter(q.now);
  const missingAt = (hour: number) => {
    const sample = rows.find((row) => row.observed_at === hour);
    return !sample || (sample.snow_depth_status === 'missing' && sample.snow_depth === null);
  };
  const missingEnd = missingAt(endHour);
  const needsSpan = snowDepthChangeHours.some((hours) => {
    const startHour = endHour - hours * HOUR;
    return startHour > cutoff && (missingEnd || missingAt(startHour));
  });
  if (!needsSpan) return snapshot;

  // Re-read the national reference, station, whole 7-day window and readings together.
  // An intervening correction or new publication is reflected in the entire response.
  return latestSnapshot(q, id, true);
}

export async function latest(q: QueryContext, id: string) {
  const { rows, weather: weatherReadings, snowfall: snow, season } = await latestReadings(q, id);
  const [row] = rows;
  if (!row) return null;
  const station = q.station(row);
  const weatherRow =
    station.elements.includes('temperature') || station.elements.includes('wind') ? weatherReadings : undefined;
  const sampleAt = (hour: number | null) =>
    observation(
      rows.find((sample) => sample.observed_at === hour),
      hour,
    );
  const current = sampleAt(row.hour);
  const currentRow =
    rows.find((sample) => sample.observed_at === row.hour) ?? rows.find((sample) => sample.rain_cells !== null);
  const precipitation = hourlyPrecipitation(currentRow?.rain_cells, row.hour);
  if (currentRow?.rain_cells && current.fetchedAt === null) {
    current.fetchedAt = stamp(currentRow.rain_fetched_at);
    current.publishedAt = stamp(currentRow.rain_published_at);
  }
  const weather = hourlyWeather(station, q.lang, weatherRow);
  const extrema = dayExtremes(station, currentRow?.extrema ?? weatherRow?.extrema, row.hour);
  const weatherFields = { ...(weather && { weather }), ...(extrema && { dayExtremes: extrema }) };
  if (!station.elements.includes('precipitation') && !station.elements.includes('snow_depth') && weather) {
    current.observedAt = weather.observedAt;
    current.fetchedAt = weather.fetchedAt;
    current.publishedAt = weather.publishedAt;
  }
  if (row.snow_id === null) {
    return {
      station,
      observation: {
        ...current,
        snowfallPeriods: [],
        snowfall1h: hourlySnowfall(undefined, null),
        ...precipitation,
        ...weatherFields,
      },
      snowDepthChanges: [],
      seasonSnowfall: null,
      source,
      url: station.url,
    };
  }
  const cells: (number | null)[] = JSON.parse(currentRow?.snowfall_cells ?? '[]') ?? [];
  const snowfallPeriods = snowfallHours.map((hours) => {
    const offset = snowfallOffset(hours);
    return {
      hours,
      ...officialSnowfall(currentRow, hours, row.hour, cells[offset] ?? null, cells[offset + 1] ?? null),
    };
  });
  const end = { observedAt: current.observedAt, snowDepth: current.snowDepth };
  const cutoff = retainedAfter(q.now);
  const snowDepthChanges = snowDepthChangeHours.map((hours) => {
    const startHour = row.hour === null ? null : row.hour - hours * HOUR;
    const previous = sampleAt(startHour);
    const start = { observedAt: previous.observedAt, snowDepth: previous.snowDepth };
    const retained = startHour !== null && startHour > cutoff;
    const change = depthChange(start.snowDepth, end.snowDepth, retained);
    const observedSpan =
      retained && (missingDepth(start.snowDepth) || missingDepth(end.snowDepth))
        ? observedDepthSpan(rows, startHour)
        : null;
    return { hours, ...change, unit: 'cm' as const, start, end, observedSpan };
  });
  return {
    station,
    observation: {
      ...current,
      snowfallPeriods,
      snowfall1h: hourlySnowfall(snow, snow?.hour ?? null),
      ...precipitation,
      ...weatherFields,
    },
    snowDepthChanges,
    seasonSnowfall: seasonSnowfall(season, q.now),
    source,
    url: station.url,
  };
}
