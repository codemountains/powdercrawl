import { DAY, HOUR, jstDayStart, jma as source, sourceUrl } from '../jma/source.ts';
import { hourlySnowfallSourceUrl, type HourlySnowfallReading } from '../jma/hourly-snowfall.ts';
import { ageMinutes, expectedObservationHour, historyLimitHours, hourlyFreshness, retainedAfter } from './hourly-time.ts';
import { dailyHistoryDefaultDays, dailyHistoryLimitDays, dailyObservation, jstDate, type DailyRow } from './daily.ts';
import { seasonSnowfall, seasonSnowfallSql, type SeasonSnowfallRow } from './season.ts';
import { areaByName, type Language } from '../stations/regions.ts';
import { masterSource, type StationRecord } from '../stations/master.ts';
import { normalizeStationQuery, resolveRegionFilter } from './filters.ts';
import { snowfallHours, snowfallOffset, type SnowfallHours } from '../jma/snowfall-periods.ts';
import { citationUrl, distanceKm, validateBounds, within, type ObservationFilters } from './discovery.ts';
import type { MetricState } from '../jma/csv.ts';
export type { MetricState } from '../jma/csv.ts';
export { dailyHistoryDefaultDays, dailyHistoryLimitDays } from './daily.ts';
export { snowfallHours, type SnowfallHours, type ObservationFilters };

const observedColumns = `o.observed_at,o.fetched_at,o.published_at,o.snow_depth,o.snow_depth_quality,
  o.snow_depth_status,o.snowfall_24h,o.snowfall_24h_quality,o.snowfall_24h_status`;
const reference = `WITH ref AS (SELECT MAX(observed_at) AS hour FROM observations
  WHERE observed_at > ?1 AND observed_at <= ?2)`;
const latestSnowfallHour = '(SELECT max(observed_at) FROM hourly_snowfall_ingests WHERE observed_at > ?1 AND observed_at <= ?2 AND digest IS NOT NULL)';
const historySpan = `span AS (SELECT max(?3, coalesce(${latestSnowfallHour}, ?3),
  coalesce((SELECT max(observed_at) FROM observations WHERE observed_at<=?2), ?3)) AS end_hour)`;
const snowfallColumns = `f.value, f.quality, f.state, f.fetched_at AS snowfall_fetched_at, f.published_at AS snowfall_published_at`;
export const snowDepthChangeHours = [72, 168] as const;

export interface Station {
  id: string; name: string; kana: string; nameEn: string; address: string;
  latitude: number; longitude: number; elevation: number;
  regionId: string; region: string; prefectureId: string; prefecture: string; url: string;
}
export type Freshness = 'fresh' | 'delayed' | 'stale' | 'missing' | 'out_of_season' | 'not_observed';
export interface Metric {
  value: number | null; quality: number | null; unit: 'cm'; state: MetricState; freshness: Freshness; sourceUrl: string | null;
}
export interface Observation {
  observedAt: string | null; ageMinutes: number | null; fetchedAt: string | null; publishedAt: string | null;
  snowDepth: Metric; snowfall24h: Metric;
}
type Status = MetricState | null;
interface ObservedRow {
  observed_at: number | null; fetched_at: number | null; published_at: number | null;
  snow_depth: number | null; snow_depth_quality: number | null; snow_depth_status: Status;
  snowfall_24h: number | null; snowfall_24h_quality: number | null; snowfall_24h_status: Status;
}
type Joined = StationRecord & ObservedRow & { hour: number | null };
type LatestRow = Joined & { snowfall_cells: string | null };
type PeriodRow = Joined & { period_value: number | null; period_quality: number | null };
type SnowfallRow = Omit<HourlySnowfallReading, 'state'> & {
  state: HourlySnowfallReading['state'] | null;
  snowfall_fetched_at: number | null;
  snowfall_published_at: number | null;
};
const stamp = (epoch: number | null | undefined) => epoch == null ? null : new Date(epoch).toISOString();

type HourlySnowfall = Metric & {
  qualitySystem: 'amedas_aqc'; observedAt: string | null; ageMinutes: number | null; fetchedAt: string | null; publishedAt: string | null;
};

function hourlySnowfall(row: SnowfallRow, hour: number | null, now: number): HourlySnowfall {
  const state = row.state ?? 'missing';
  return {
    value: row.value, quality: row.quality, unit: 'cm', state, qualitySystem: 'amedas_aqc',
    freshness: hour === null ? 'missing' : state === 'observed' ? hourlyFreshness(hour, now) : state,
    observedAt: stamp(hour), ageMinutes: state === 'observed' ? ageMinutes(hour, now) : null,
    fetchedAt: stamp(row.snowfall_fetched_at), publishedAt: stamp(row.snowfall_published_at),
    sourceUrl: row.state !== null && hour !== null ? hourlySnowfallSourceUrl(hour) : null,
  };
}

function metric(kind: 'snc' | 'sndall', value: number | null, quality: number | null,
  status: Status, hour: number | null, now: number, hasRow: boolean): Metric {
  const state = status ?? (value === null ? 'missing' : 'observed');
  let freshness: Freshness;
  if (state === 'out_of_season' || state === 'not_observed' || state === 'missing') freshness = state;
  else if (hour === null) freshness = 'missing';
  else freshness = hourlyFreshness(hour, now);
  return { value, quality, unit: 'cm', state, freshness, sourceUrl: hasRow && hour !== null && state !== 'out_of_season' ? sourceUrl(kind, hour) : null };
}

export function hasReading(metric: Metric) {
  return metric.state === 'observed' || metric.state === 'no_phenomenon';
}

function observation(row: ObservedRow | undefined, hour: number | null, now: number, hasPeriodReading = false): Observation {
  const hasRow = row?.observed_at != null;
  const snowDepth = metric('snc', row?.snow_depth ?? null, row?.snow_depth_quality ?? null, row?.snow_depth_status ?? null, hour, now, hasRow);
  const snowfall24h = metric('sndall', row?.snowfall_24h ?? null, row?.snowfall_24h_quality ?? null, row?.snowfall_24h_status ?? null, hour, now, hasRow);
  return {
    ageMinutes: hasReading(snowDepth) || hasReading(snowfall24h) || hasPeriodReading ? ageMinutes(hour, now) : null,
    observedAt: stamp(hour), fetchedAt: stamp(row?.fetched_at), publishedAt: stamp(row?.published_at),
    snowDepth, snowfall24h,
  };
}

function depthEndpoint({ observedAt, ageMinutes, snowDepth }: Observation) {
  return { observedAt, ageMinutes: hasReading(snowDepth) ? ageMinutes : null, snowDepth };
}

function periodState(row: ObservedRow | undefined, hours: SnowfallHours, value: number | null, quality: number | null) {
  if (hours === 24) return row?.snowfall_24h_status ?? 'missing';
  if (row?.snowfall_24h_status === 'out_of_season') return 'out_of_season';
  if (quality === 0) return 'not_observed';
  return value === null ? 'missing' : 'observed';
}

function officialSnowfall(row: ObservedRow | undefined, hours: SnowfallHours, hour: number | null, now: number,
  value: number | null, quality: number | null) {
  if (hours === 24) {
    value = row?.snowfall_24h ?? null;
    quality = row?.snowfall_24h_quality ?? null;
  }
  const state = periodState(row, hours, value, quality);
  return metric('sndall', value, quality, state, hour, now, row?.observed_at != null);
}

function usableValue(value: number | null, status: Status, quality: number | null): value is number {
  return status === 'observed' && (quality === 8 || quality === 5) && value !== null && Number.isFinite(value);
}

function depthChange(start: Metric, end: Metric, retained: boolean): { value: number | null; zeroAssumedAt: 'start' | 'end' | null } {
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

function observedDepthSpan(rows: Joined[], startHour: number, now: number) {
  const valid = (row: Joined) => row.observed_at !== null && row.observed_at >= startHour
    && usableValue(row.snow_depth, row.snow_depth_status, row.snow_depth_quality);
  // The range query returns one row per observed hour in ascending order.
  const first = rows.find(valid);
  const last = rows.findLast(valid);
  if (!first || !last || first === last) return null;
  const point = (row: Joined) => depthEndpoint(observation(row, row.observed_at, now));
  return { value: last.snow_depth! - first.snow_depth!, start: point(first), end: point(last) };
}

function integer(value: number, min: number, max: number, field: string) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${field}`);
  return value;
}
function areaId(region?: string) {
  const area = resolveRegionFilter(region);
  if (!area) throw new RangeError('Unknown region');
  return area.id;
}
function areaFilter(regionId: string | undefined, param: number) {
  return regionId ? ` AND (s.region_id=?${param} OR s.prefecture_id=?${param})` : '';
}

function queryKana(input: string) {
  return input.replace(/[ぁ-ゖ]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0x60));
}

type StationFilters = { query?: string; region?: string };

function stationFilter({ query = '', region }: StationFilters) {
  const text = normalizeStationQuery(query);
  if (text === null) throw new RangeError('Search text is too long');
  const regionId = areaId(region);
  const params: string[] = [];
  let where = ' FROM stations s WHERE s.active=1';
  if (text) {
    params.push(text, queryKana(text), areaByName(text)?.id ?? '');
    where += ` AND (instr(s.id,?1)>0 OR instr(s.name,?1)>0 OR instr(s.kana,?2)>0
      OR instr(lower(s.name_en),lower(?1))>0 OR instr(s.address,?1)>0
      OR s.prefecture_id=?3 OR s.region_id=?3)`;
  }
  if (regionId) {
    params.push(regionId);
    where += areaFilter(regionId, params.length);
  }
  return { where, params, text, regionId };
}

export class SnowData {
  readonly db: D1Database;
  readonly base: string;
  readonly lang: Language;
  readonly now: number;
  rowsRead = 0;

  constructor(db: D1Database, origin: string, lang: Language = 'ja', now: number = Date.now()) {
    this.db = db;
    this.base = new URL(origin).origin + (lang === 'en' ? '/en' : '');
    this.lang = lang;
    this.now = now;
  }

  private record(operation: string, results: D1Result<unknown>[]) {
    const rowsRead = results.reduce((sum, response) => sum + response.meta.rows_read, 0);
    this.rowsRead += rowsRead;
    console.log(JSON.stringify({ operation: 'query.' + operation, rowsRead, rowsWritten: 0 }));
  }

  private async read<T>(operation: string, sql: string, params: unknown[] = []) {
    const response = await this.db.prepare(sql).bind(...params).all<T>();
    this.record(operation, [response]);
    return response.results;
  }

  private station(row: StationRecord): Station {
    return {
      id: row.id, name: row.name, nameEn: row.name_en, kana: row.kana, address: row.address,
      latitude: row.latitude, longitude: row.longitude, elevation: row.elevation,
      prefectureId: row.prefecture_id, prefecture: areaByName(row.prefecture_id)![this.lang],
      regionId: row.region_id, region: areaByName(row.region_id)![this.lang],
      url: this.base + '/stations/' + row.id,
    };
  }

  async listStations(filters: StationFilters = {}) {
    const { where, params } = stationFilter(filters);
    const rows = await this.read<StationRecord>('search', 'SELECT s.*' + where + ' ORDER BY s.id', params);
    return rows.map(row => this.station(row));
  }

  async search({ limit = 20, offset = 0, ...filters }: StationFilters & { limit?: number; offset?: number } = {}) {
    integer(limit, 1, 100, 'limit');
    integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const { where, params, text, regionId } = stationFilter(filters);
    const result = await this.db.batch<StationRecord & { total: number }>([
      this.db.prepare('SELECT COUNT(*) AS total' + where).bind(...params),
      this.db.prepare('SELECT s.*' + where + ' ORDER BY s.id LIMIT ? OFFSET ?').bind(...params, limit, offset),
    ]);
    this.record('search', result);
    const url = new URL(this.base + '/stations');
    if (text) url.searchParams.set('q', text);
    if (regionId) url.searchParams.set('region', regionId);
    return { total: result[0].results[0].total, stations: result[1].results.map(row => this.station(row)), url: url.href, source };
  }

  async stationIds() {
    const rows = await this.read<{ id: string }>('stationIds', 'SELECT id FROM stations WHERE active=1 ORDER BY id');
    return rows.map(row => row.id);
  }

  async regions() {
    const rows = await this.read<{ region_id: string; prefecture_id: string; count: number }>('regions',
      'SELECT region_id,prefecture_id,COUNT(*) AS count FROM stations WHERE active=1 GROUP BY prefecture_id,region_id');
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const id of new Set([row.region_id, row.prefecture_id])) counts.set(id, (counts.get(id) ?? 0) + row.count);
    }
    return [...counts].map(([id, count]) => ({ id, name: areaByName(id)![this.lang], count }));
  }

  private async latestRows(id: string) {
    const cutoff = retainedAfter(this.now);
    const params = [cutoff, this.now, id, ...snowDepthChangeHours.map(hours => hours * HOUR)];
    const latestColumns = `${observedColumns},ref.hour,
      CASE WHEN o.observed_at=ref.hour THEN json_extract(o.extras,'$.sndall') END AS snowfall_cells`;
    const rows = await this.read<LatestRow>('latest', `${reference}, offsets(ms) AS (VALUES (0),(?4),(?5))
      SELECT s.*, ${latestColumns} FROM stations s CROSS JOIN ref CROSS JOIN offsets
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=ref.hour-offsets.ms AND o.observed_at>?1
      WHERE s.active=1 AND s.id=?3`, params);
    const endHour = rows[0]?.hour;
    if (endHour == null) return rows;
    const missingAt = (hour: number) => {
      const sample = rows.find(row => row.observed_at === hour);
      return !sample || (sample.snow_depth_status === 'missing' && sample.snow_depth === null);
    };
    const missingEnd = missingAt(endHour);
    const needsSpan = snowDepthChangeHours.some(hours => {
      const startHour = endHour - hours * HOUR;
      return startHour > cutoff && (missingEnd || missingAt(startHour));
    });
    if (!needsSpan) return rows;

    // Re-read the national reference, station and whole 7-day window together.
    // An intervening correction or new publication is reflected in the entire response.
    return this.read<LatestRow>('latest', `${reference}
      SELECT s.*, ${latestColumns} FROM stations s CROSS JOIN ref
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at BETWEEN ref.hour-?4 AND ref.hour
        AND o.observed_at>?1
      WHERE s.active=1 AND s.id=?3 ORDER BY o.observed_at`,
    [cutoff, this.now, id, Math.max(...snowDepthChangeHours) * HOUR]);
  }

  async latest(id: string) {
    const rows = await this.latestRows(id);
    const [row] = rows;
    if (!row) return null;
    const station = this.station(row);
    const sampleAt = (hour: number | null) => observation(rows.find(sample => sample.observed_at === hour), hour, this.now);
    const currentRow = rows.find(sample => sample.observed_at === row.hour);
    const cells: (number | null)[] = JSON.parse(currentRow?.snowfall_cells ?? '[]') ?? [];
    const snowfallPeriods = snowfallHours.map(hours => {
      const offset = snowfallOffset(hours);
      return { hours, ...officialSnowfall(currentRow, hours, row.hour, this.now, cells[offset] ?? null, cells[offset + 1] ?? null) };
    });
    const current = observation(currentRow, row.hour, this.now, snowfallPeriods.some(hasReading));
    const end = depthEndpoint(current);
    const cutoff = retainedAfter(this.now);
    const snowDepthChanges = snowDepthChangeHours.map(hours => {
      const startHour = row.hour === null ? null : row.hour - hours * HOUR;
      const start = depthEndpoint(sampleAt(startHour));
      const retained = startHour !== null && startHour > cutoff;
      const change = depthChange(start.snowDepth, end.snowDepth, retained);
      const observedSpan = retained && (missingDepth(start.snowDepth) || missingDepth(end.snowDepth))
        ? observedDepthSpan(rows, startHour, this.now) : null;
      return { hours, ...change, unit: 'cm' as const, start, end, observedSpan };
    });
    // The AMeDAS map can publish before the CSV. Keep the CSV comparison times intact
    // and never carry a previous hour's snowfall into a newer CSV observation.
    const [snow] = await this.read<SnowfallRow & { hour: number | null }>('latest',
      `WITH target AS (SELECT max(hour) AS hour FROM (SELECT ${latestSnowfallHour} AS hour UNION ALL SELECT ?3))
       SELECT target.hour, ${snowfallColumns} FROM target LEFT JOIN hourly_snowfall f
       ON f.station_id=?4 AND f.observed_at=target.hour`, [cutoff, this.now, row.hour, id]);
    const [season] = await this.read<SeasonSnowfallRow>('latest', seasonSnowfallSql, [id]);
    return { station, observation: { ...current, snowfallPeriods, snowfall1h: hourlySnowfall(snow, snow.hour, this.now) },
      snowDepthChanges, seasonSnowfall: seasonSnowfall(season, this.now), source, url: station.url };
  }

  async region(id: string) {
    const area = areaByName(id);
    if (!area) return null;
    const rows = await this.read<Joined>('region', `${reference}
      SELECT s.*, ${observedColumns},ref.hour FROM stations s CROSS JOIN ref
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=ref.hour
      WHERE s.active=1 AND (s.region_id=?3 OR s.prefecture_id=?3) ORDER BY s.id`, [retainedAfter(this.now), this.now, area.id]);
    if (!rows.length) return null;
    return { stations: rows.map(row => ({ station: this.station(row), observation: observation(row, row.hour, this.now) })),
      observedAt: stamp(rows[0].hour), ageMinutes: ageMinutes(rows[0].hour, this.now),
      name: area[this.lang], source, url: this.base + '/regions/' + area.id };
  }

  async history(id: string, hours = 72) {
    integer(hours, 1, historyLimitHours, 'hours');
    // Include an already-collected current hour, without anchoring the window to stale data.
    const expected = expectedObservationHour(this.now);
    const cutoff = retainedAfter(this.now);
    const sql = `WITH RECURSIVE ${historySpan},
      slots(hour, remaining) AS (SELECT end_hour, ?4 FROM span
        UNION ALL SELECT hour-?5, remaining-1 FROM slots WHERE remaining>1 AND hour-?5>?1)
      SELECT s.*,slots.hour,${observedColumns},${snowfallColumns} FROM stations s CROSS JOIN slots
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=slots.hour
      LEFT JOIN hourly_snowfall f ON f.station_id=s.id AND f.observed_at=slots.hour
      WHERE s.id=?6 AND s.active=1 ORDER BY slots.hour`;
    const rows = await this.read<Joined & SnowfallRow>('history', sql, [cutoff, this.now, expected, hours, HOUR, id]);
    if (!rows.length) return null;
    const station = this.station(rows[0]);
    const observations = rows.map(row => ({ ...observation(row, row.hour, this.now), snowfall1h: hourlySnowfall(row, row.hour, this.now) }));
    const available = rows.filter(row => row.observed_at !== null || row.snowfall_published_at !== null);
    return { station, hours, observations, availableFrom: stamp(available[0]?.hour), availableTo: stamp(available.at(-1)?.hour),
      source, url: station.url + '/hourly' + (hours === 72 ? '' : '?hours=' + hours) };
  }

  async dailyHistory(id: string, days = dailyHistoryDefaultDays) {
    integer(days, 1, dailyHistoryLimitDays, 'days');
    const end = jstDayStart(this.now) - DAY;
    const start = end - (days - 1) * DAY;
    const rows = await this.read<StationRecord & DailyRow>('dailyHistory', `SELECT s.*,d.*
      FROM stations s LEFT JOIN daily_observations d ON d.station_id=s.id AND d.day BETWEEN ?2 AND ?3
      WHERE s.id=?1 AND s.active=1 ORDER BY d.day`, [id, start, end]);
    if (!rows.length) return null;
    const station = this.station(rows[0]);
    const byDay = new Map<number, DailyRow>();
    for (const row of rows) {
      if (row.day !== null) byDay.set(row.day, row);
    }
    const observations = [];
    for (let day = start; day <= end; day += DAY) {
      observations.push(dailyObservation(byDay.get(day), day, end));
    }
    const first = rows[0].day;
    const last = rows[rows.length - 1].day;
    return { station, interval: 'daily' as const, days, observations,
      availableFrom: first === null ? null : jstDate(first), availableTo: last === null ? null : jstDate(last),
      source, url: station.url + '/daily' + (days === dailyHistoryDefaultDays ? '' : '?days=' + days) };
  }

  async nearby({ latitude, longitude, radiusKm = 50, limit = 20 }: {
    latitude: number; longitude: number; radiusKm?: number; limit?: number;
  }) {
    if (!within(latitude, -90, 90) || !within(longitude, -180, 180)) throw new RangeError('Invalid coordinates');
    if (!within(radiusKm, 0, 200) || radiusKm === 0) throw new RangeError('Invalid radius');
    integer(limit, 1, 100, 'limit');
    // Any meridional degree exceeds 110 km; this range includes every station in the circle.
    const latitudeSpan = radiusKm / 110;
    const rows = await this.read<StationRecord>('nearby',
      'SELECT * FROM stations WHERE active=1 AND latitude BETWEEN ?1 AND ?2',
      [latitude - latitudeSpan, latitude + latitudeSpan]);
    const nearby = rows.map(row => ({ row, distanceKm: distanceKm(latitude, longitude, row.latitude, row.longitude) }))
      .filter(item => item.distanceKm <= radiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm || a.row.id.localeCompare(b.row.id));
    const url = citationUrl(this.base + '/stations/nearby', {
      latitude, longitude, radius_km: radiusKm === 50 ? undefined : radiusKm, limit: limit === 20 ? undefined : limit,
    });
    return { stations: nearby.slice(0, limit).map(item => ({
      station: this.station(item.row), distanceKm: Math.round(item.distanceKm * 1000) / 1000,
    })), total: nearby.length, source: masterSource, url };
  }

  async statistics(id: string, hours = 168) {
    integer(hours, 1, historyLimitHours, 'hours');
    type StatisticsRow = StationRecord & {
      end_hour: number; minimum: number | null; maximum: number | null; mean: number | null;
      valid_count: number; quasi_normal: number; last_valid: number | null;
    };
    const [row] = await this.read<StatisticsRow>('statistics', `WITH ${historySpan}
      SELECT s.*,span.end_hour,min(o.snow_depth) AS minimum,max(o.snow_depth) AS maximum,avg(o.snow_depth) AS mean,
        count(o.snow_depth) AS valid_count,count(CASE WHEN o.snow_depth_quality=5 THEN 1 END) AS quasi_normal,
        max(o.observed_at) AS last_valid
      FROM stations s CROSS JOIN span LEFT JOIN observations o ON o.station_id=s.id
        AND o.observed_at BETWEEN span.end_hour-?4 AND span.end_hour AND o.observed_at>?1
        AND o.snow_depth_status='observed' AND o.snow_depth_quality IN (8,5) AND o.snow_depth IS NOT NULL
      WHERE s.active=1 AND s.id=?5 GROUP BY s.id`,
    [retainedAfter(this.now), this.now, expectedObservationHour(this.now), (hours - 1) * HOUR, id]);
    if (!row) return null;
    const station = this.station(row);
    const freshness: Freshness = row.last_valid === null ? 'missing' : hourlyFreshness(row.last_valid, this.now);
    return { station, hours, start: new Date(row.end_hour - (hours - 1) * HOUR).toISOString(),
      end: new Date(row.end_hour).toISOString(), unit: 'cm' as const,
      snowDepth: { min: row.minimum, max: row.maximum, mean: row.mean, validCount: row.valid_count, expectedCount: hours,
        coverage: row.valid_count / hours, quasiNormalCount: row.quasi_normal },
      lastValidObservedAt: stamp(row.last_valid), ageMinutes: ageMinutes(row.last_valid, this.now), freshness, source,
      url: citationUrl(station.url + '/statistics', { hours: hours === 168 ? undefined : hours }),
      historyUrl: citationUrl(station.url + '/hourly', { hours: hours === 72 ? undefined : hours }) };
  }

  private snapshot(operation: string, hours: SnowfallHours, where: string, params: unknown[]) {
    const offset = snowfallOffset(hours);
    const columns = hours === 24 ? 'o.snowfall_24h AS period_value,o.snowfall_24h_quality AS period_quality' :
      `json_extract(o.extras,'$.sndall[${offset}]') AS period_value,
       json_extract(o.extras,'$.sndall[${offset + 1}]') AS period_quality`;
    return this.read<PeriodRow>(operation, `${reference}
      SELECT s.id,s.name,s.name_en,s.kana,s.address,s.latitude,s.longitude,s.elevation,
        s.prefecture_id,s.region_id,${observedColumns},${columns},(SELECT hour FROM ref) AS hour
      FROM stations s LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=(SELECT hour FROM ref)
      WHERE s.active=1 ${where}`, [retainedAfter(this.now), this.now, ...params]);
  }

  private periodObservation(row: PeriodRow, hours: SnowfallHours) {
    const snowfall = officialSnowfall(row, hours, row.hour, this.now, row.period_value, row.period_quality);
    return { station: this.station(row), observation: observation(row, row.hour, this.now, hasReading(snowfall)), snowfall };
  }

  async compare(stationIds: string[], hours: SnowfallHours = 24) {
    integer(stationIds.length, 2, 10, 'station count');
    if (new Set(stationIds).size !== stationIds.length || stationIds.some(id => !/^\d{5}$/.test(id))) {
      throw new RangeError('Station IDs must be distinct five-digit numbers');
    }
    const rows = await this.snapshot('compare', hours,
      `AND s.id IN (${stationIds.map((_, index) => '?' + (index + 3)).join(',')})`, stationIds);
    const byId = new Map(rows.map(row => [row.id, row]));
    const ordered = stationIds.flatMap(id => {
      const row = byId.get(id);
      return row ? [this.periodObservation(row, hours)] : [];
    });
    const url = citationUrl(this.base + '/stations/compare', {
      station_ids: stationIds.join(','), period_hours: hours === 24 ? undefined : hours,
    });
    return { rows: ordered, missingStationIds: stationIds.filter(id => !byId.has(id)), observedAt: stamp(rows[0]?.hour),
      ageMinutes: ageMinutes(rows[0]?.hour, this.now), hours, source, url };
  }

  async searchObservations(filters: ObservationFilters = {}) {
    const { hours = 24, region, sort = 'snowfall', order = 'desc', limit = 20,
      minElevation, maxElevation, minSnowDepth, maxSnowDepth, minSnowfall, maxSnowfall } = filters;
    integer(limit, 1, 100, 'limit');
    validateBounds('elevation', minElevation, maxElevation);
    validateBounds('snow depth', minSnowDepth, maxSnowDepth, 0);
    validateBounds('snowfall', minSnowfall, maxSnowfall, 0);
    if (!['snowfall', 'snow_depth'].includes(sort) || !['asc', 'desc'].includes(order)) throw new RangeError('Invalid ordering');
    const id = areaId(region);
    const rows = await this.snapshot('searchObservations', hours, areaFilter(id, 3), id ? [id] : []);
    const hour = rows[0]?.hour ?? null;
    const requiresSnowfall = sort === 'snowfall' || minSnowfall !== undefined || maxSnowfall !== undefined;
    const requiresDepth = sort === 'snow_depth' || minSnowDepth !== undefined || maxSnowDepth !== undefined;
    const candidates = hour === null || hourlyFreshness(hour, this.now) === 'stale' ? [] : rows.filter(row => {
      if (!within(row.elevation, minElevation, maxElevation)) return false;
      if (requiresDepth && (!usableValue(row.snow_depth, row.snow_depth_status, row.snow_depth_quality)
        || !within(row.snow_depth, minSnowDepth, maxSnowDepth))) return false;
      if (requiresSnowfall) {
        const state = periodState(row, hours, row.period_value, row.period_quality);
        if (!usableValue(row.period_value, state, row.period_quality) || !within(row.period_value, minSnowfall, maxSnowfall)) return false;
      }
      return true;
    });
    const key = sort === 'snowfall' ? 'period_value' : 'snow_depth';
    const direction = order === 'desc' ? -1 : 1;
    candidates.sort((a, b) => direction * (a[key]! - b[key]!) || a.id.localeCompare(b.id));
    const url = citationUrl(this.base + '/observations/search', {
      region: id, period_hours: hours === 24 ? undefined : hours, min_elevation: minElevation, max_elevation: maxElevation,
      min_snow_depth: minSnowDepth, max_snow_depth: maxSnowDepth, min_snowfall: minSnowfall, max_snowfall: maxSnowfall,
      sort: sort === 'snowfall' ? undefined : sort, order: order === 'desc' ? undefined : order, limit: limit === 20 ? undefined : limit,
    });
    return { rows: candidates.slice(0, limit).map(row => this.periodObservation(row, hours)), observedAt: stamp(hour),
      ageMinutes: ageMinutes(hour, this.now), hours, total: candidates.length, source, url };
  }

  async rankings({ region, limit = 20, hours = 24 }: {region?: string; limit?: number; hours?: SnowfallHours} = {}) {
    integer(limit, 1, 100, 'limit');
    const id = areaId(region);
    // Window functions re-read temporary tables several times in D1. Rank one shared snapshot in memory.
    const rows = await this.snapshot('rankings', hours, areaFilter(id, 3), id ? [id] : []);
    const total = rows.length;
    const hour = rows[0]?.hour ?? null;
    const candidates = hour === null || hourlyFreshness(hour, this.now) === 'stale' ? [] : rows.filter(row =>
      usableValue(row.period_value, periodState(row, hours, row.period_value, row.period_quality), row.period_quality))
      .sort((a, b) => b.period_value! - a.period_value! || a.id.localeCompare(b.id));
    const eligible = candidates.length;
    const path = this.base + (id ? '/regions/' + id : '') + '/rankings/snowfall/' + hours + 'h';
    let rank = 0;
    return {
      rows: candidates.slice(0, limit).map((row, index) => {
        if (index === 0 || row.period_value !== candidates[index - 1].period_value) rank = index + 1;
        const { station, observation, snowfall: reading } = this.periodObservation(row, hours);
        return { rank, station, observation, reading };
      }),
      observedAt: stamp(hour), ageMinutes: ageMinutes(hour, this.now), hours, total, excluded: total - eligible, eligible,
      source, url: citationUrl(path, { limit: limit === 20 ? undefined : limit }),
    };
  }
}
