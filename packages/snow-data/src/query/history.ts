import { DAY, HOUR, jstDayStart, jma as source } from '../jma/source.ts';
import { expectedObservationHour, historyLimitHours, retainedAfter } from './hourly-time.ts';
import { dailyHistoryDefaultDays, dailyHistoryLimitDays, dailyObservation, jstDate, type DailyRow } from './daily.ts';
import type { StationRecord } from '../stations/master.ts';
import { citationUrl } from './discovery.ts';
import { defaultHistoryHours, defaultStatisticsHours } from './defaults.ts';
import { historySpan, integer, type QueryContext } from './context.ts';
import { hourlySnowfall, observation, observedColumns, snowfallColumns, stamp, type Joined, type SnowfallRow } from './readings.ts';

export async function history(q: QueryContext, id: string, hours = defaultHistoryHours) {
  integer(hours, 1, historyLimitHours, 'hours');
  // Include an already-collected current hour, without anchoring the window to stale data.
  const expected = expectedObservationHour(q.now);
  const cutoff = retainedAfter(q.now);
  const sql = `WITH RECURSIVE ${historySpan},
    slots(hour, remaining) AS (SELECT end_hour, ?4 FROM span
      UNION ALL SELECT hour-?5, remaining-1 FROM slots WHERE remaining>1 AND hour-?5>?1)
    SELECT s.*,slots.hour,${observedColumns},${snowfallColumns} FROM stations s CROSS JOIN slots
    LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=slots.hour
    LEFT JOIN hourly_snowfall f ON f.station_id=s.id AND f.observed_at=slots.hour
    WHERE s.id=?6 AND s.active=1 ORDER BY slots.hour`;
  const rows = await q.read<Joined & SnowfallRow>('history', sql, [cutoff, q.now, expected, hours, HOUR, id]);
  if (!rows.length) return null;
  const station = q.station(rows[0]);
  const observations = rows.map(row => ({ ...observation(row, row.hour), snowfall1h: hourlySnowfall(row, row.hour) }));
  const available = rows.filter(row => row.observed_at !== null || row.snowfall_published_at !== null);
  return { station, hours, observations, availableFrom: stamp(available[0]?.hour), availableTo: stamp(available.at(-1)?.hour),
    source, url: station.url + '/hourly' + (hours === defaultHistoryHours ? '' : '?hours=' + hours) };
}

export async function dailyHistory(q: QueryContext, id: string, days = dailyHistoryDefaultDays) {
  integer(days, 1, dailyHistoryLimitDays, 'days');
  const end = jstDayStart(q.now) - DAY;
  const start = end - (days - 1) * DAY;
  const rows = await q.read<StationRecord & DailyRow>('dailyHistory', `SELECT s.*,d.*
    FROM stations s LEFT JOIN daily_observations d ON d.station_id=s.id AND d.day BETWEEN ?2 AND ?3
    WHERE s.id=?1 AND s.active=1 ORDER BY d.day`, [id, start, end]);
  if (!rows.length) return null;
  const station = q.station(rows[0]);
  const byDay = new Map<number, DailyRow>();
  for (const row of rows) {
    if (row.day !== null) byDay.set(row.day, row);
  }
  const observations = [];
  for (let day = start; day <= end; day += DAY) {
    observations.push(dailyObservation(byDay.get(day), day));
  }
  const first = rows[0].day;
  const last = rows[rows.length - 1].day;
  return { station, interval: 'daily' as const, days, observations,
    availableFrom: first === null ? null : jstDate(first), availableTo: last === null ? null : jstDate(last),
    source, url: station.url + '/daily' + (days === dailyHistoryDefaultDays ? '' : '?days=' + days) };
}

export async function statistics(q: QueryContext, id: string, hours = defaultStatisticsHours) {
  integer(hours, 1, historyLimitHours, 'hours');
  type StatisticsRow = StationRecord & {
    end_hour: number; minimum: number | null; maximum: number | null; mean: number | null;
    valid_count: number; quasi_normal: number; last_valid: number | null;
  };
  const [row] = await q.read<StatisticsRow>('statistics', `WITH ${historySpan}
    SELECT s.*,span.end_hour,min(o.snow_depth) AS minimum,max(o.snow_depth) AS maximum,avg(o.snow_depth) AS mean,
      count(o.snow_depth) AS valid_count,count(CASE WHEN o.snow_depth_quality=5 THEN 1 END) AS quasi_normal,
      max(o.observed_at) AS last_valid
    FROM stations s CROSS JOIN span LEFT JOIN observations o ON o.station_id=s.id
      AND o.observed_at BETWEEN span.end_hour-?4 AND span.end_hour AND o.observed_at>?1
      AND o.snow_depth_status='observed' AND o.snow_depth_quality IN (8,5) AND o.snow_depth IS NOT NULL
    WHERE s.active=1 AND s.id=?5 GROUP BY s.id`,
  [retainedAfter(q.now), q.now, expectedObservationHour(q.now), (hours - 1) * HOUR, id]);
  if (!row) return null;
  const station = q.station(row);
  return { station, hours, start: new Date(row.end_hour - (hours - 1) * HOUR).toISOString(),
    end: new Date(row.end_hour).toISOString(), unit: 'cm' as const,
    snowDepth: { min: row.minimum, max: row.maximum, mean: row.mean, validCount: row.valid_count, expectedCount: hours,
      coverage: row.valid_count / hours, quasiNormalCount: row.quasi_normal },
    lastValidObservedAt: stamp(row.last_valid), source,
    url: citationUrl(station.url + '/statistics', { hours: hours === defaultStatisticsHours ? undefined : hours }),
    historyUrl: citationUrl(station.url + '/hourly', { hours: hours === defaultHistoryHours ? undefined : hours }) };
}
