import { DAY, HOUR, jstDayStart, jma as source, sourceUrl } from '../jma/source.ts';
import { hourlySnowfallSourceUrl, type HourlySnowfallReading } from '../jma/hourly-snowfall.ts';
import { expectedObservationHour, historyLimitHours, hourlyFreshness, retainedAfter } from './hourly-time.ts';
import { dailyHistoryDefaultDays, dailyHistoryLimitDays, dailyObservation, jstDate, type DailyRow } from './daily.ts';
import { seasonSnowfall, seasonSnowfallSql, type SeasonSnowfallRow } from './season.ts';
import { areaByName, type Language } from '../stations/regions.ts';
import type { StationRecord } from '../stations/master.ts';
import { normalizeStationQuery, resolveRegionFilter } from './filters.ts';
import type { MetricState } from '../jma/csv.ts';
export type { MetricState } from '../jma/csv.ts';
export { dailyHistoryDefaultDays, dailyHistoryLimitDays } from './daily.ts';

const observedColumns = `o.observed_at,o.fetched_at,o.published_at,o.snow_depth,o.snow_depth_quality,
  o.snow_depth_status,o.snowfall_24h,o.snowfall_24h_quality,o.snowfall_24h_status`;
const reference = `WITH ref AS (SELECT MAX(observed_at) AS hour FROM observations
  WHERE observed_at > ?1 AND observed_at <= ?2)`;
const latestSnowfallHour = '(SELECT max(observed_at) FROM hourly_snowfall_ingests WHERE observed_at > ?1 AND observed_at <= ?2 AND digest IS NOT NULL)';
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
  observedAt: string | null; fetchedAt: string | null; publishedAt: string | null;
  snowDepth: Metric; snowfall24h: Metric;
}
type Status = MetricState | null;
interface ObservedRow {
  observed_at: number | null; fetched_at: number | null; published_at: number | null;
  snow_depth: number | null; snow_depth_quality: number | null; snow_depth_status: Status;
  snowfall_24h: number | null; snowfall_24h_quality: number | null; snowfall_24h_status: Status;
}
type Joined = StationRecord & ObservedRow & { hour: number | null };
type SnowfallRow = Omit<HourlySnowfallReading, 'state'> & {
  state: HourlySnowfallReading['state'] | null;
  snowfall_fetched_at: number | null;
  snowfall_published_at: number | null;
};
const stamp = (epoch: number | null | undefined) => epoch == null ? null : new Date(epoch).toISOString();

type HourlySnowfall = Metric & {
  qualitySystem: 'amedas_aqc'; observedAt: string | null; fetchedAt: string | null; publishedAt: string | null;
};

function hourlySnowfall(row: SnowfallRow, hour: number | null, now: number): HourlySnowfall {
  const state = row.state ?? 'missing';
  return {
    value: row.value, quality: row.quality, unit: 'cm', state, qualitySystem: 'amedas_aqc',
    freshness: hour === null ? 'missing' : state === 'observed' ? hourlyFreshness(hour, now) : state,
    observedAt: stamp(hour), fetchedAt: stamp(row.snowfall_fetched_at), publishedAt: stamp(row.snowfall_published_at),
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

function observation(row: ObservedRow | undefined, hour: number | null, now: number): Observation {
  const hasRow = row?.observed_at != null;
  return {
    observedAt: stamp(hour), fetchedAt: stamp(row?.fetched_at), publishedAt: stamp(row?.published_at),
    snowDepth: metric('snc', row?.snow_depth ?? null, row?.snow_depth_quality ?? null, row?.snow_depth_status ?? null, hour, now, hasRow),
    snowfall24h: metric('sndall', row?.snowfall_24h ?? null, row?.snowfall_24h_quality ?? null, row?.snowfall_24h_status ?? null, hour, now, hasRow),
  };
}

function usableDepth(value: number | null, status: Status, quality: number | null): value is number {
  return status === 'observed' && (quality === 8 || quality === 5) && value !== null && Number.isFinite(value);
}

function depthChange(start: Metric, end: Metric, retained: boolean): { value: number | null; zeroAssumedAt: 'start' | 'end' | null } {
  const from = start.value;
  const to = end.value;
  const validStart = usableDepth(from, start.state, start.quality);
  const validEnd = usableDepth(to, end.state, end.quality);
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
    && usableDepth(row.snow_depth, row.snow_depth_status, row.snow_depth_quality);
  // The range query returns one row per observed hour in ascending order.
  const first = rows.find(valid);
  const last = rows.findLast(valid);
  if (!first || !last || first === last) return null;
  const point = (row: Joined) => ({
    observedAt: new Date(row.observed_at!).toISOString(),
    snowDepth: observation(row, row.observed_at, now).snowDepth,
  });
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
    const rows = await this.read<Joined>('latest', `${reference}, offsets(ms) AS (VALUES (0),(?4),(?5))
      SELECT s.*, ${observedColumns},ref.hour FROM stations s CROSS JOIN ref CROSS JOIN offsets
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
    return this.read<Joined>('latest', `${reference}
      SELECT s.*, ${observedColumns},ref.hour FROM stations s CROSS JOIN ref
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
    const current = sampleAt(row.hour);
    const end = { observedAt: current.observedAt, snowDepth: current.snowDepth };
    const cutoff = retainedAfter(this.now);
    const snowDepthChanges = snowDepthChangeHours.map(hours => {
      const startHour = row.hour === null ? null : row.hour - hours * HOUR;
      const previous = sampleAt(startHour);
      const start = { observedAt: previous.observedAt, snowDepth: previous.snowDepth };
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
    return { station, observation: { ...current, snowfall1h: hourlySnowfall(snow, snow.hour, this.now) },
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
      observedAt: stamp(rows[0].hour), name: area[this.lang], source, url: this.base + '/regions/' + area.id };
  }

  async history(id: string, hours = 72) {
    integer(hours, 1, historyLimitHours, 'hours');
    // Include an already-collected current hour, without anchoring the window to stale data.
    const expected = expectedObservationHour(this.now);
    const cutoff = retainedAfter(this.now);
    const sql = `WITH RECURSIVE span AS (SELECT max(?3, coalesce(${latestSnowfallHour}, ?3),
      coalesce((SELECT max(observed_at) FROM observations WHERE observed_at<=?2), ?3)) AS end_hour),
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

  async rankings({ region, limit = 20 }: {region?: string; limit?: number} = {}) {
    integer(limit, 1, 100, 'limit');
    const id = areaId(region);
    const params: unknown[] = [retainedAfter(this.now), this.now];
    if (id) params.push(id);
    // Window functions re-read temporary tables several times in D1. Read the
    // nationwide snapshot once, then rank only the eligible stations in memory.
    const rows = await this.read<Joined>('rankings', `${reference}
      SELECT s.id,s.name,s.name_en,s.kana,s.address,s.latitude,s.longitude,s.elevation,
        s.prefecture_id,s.region_id,${observedColumns},(SELECT hour FROM ref) AS hour
      FROM stations s LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=(SELECT hour FROM ref)
      WHERE s.active=1 ${areaFilter(id, 3)}`, params);
    const total = rows.length;
    const hour = rows[0]?.hour ?? null;
    const candidates = hour === null || hourlyFreshness(hour, this.now) === 'stale' ? [] :
      rows.filter(row => row.snowfall_24h !== null && row.snowfall_24h_status === 'observed'
        && (row.snowfall_24h_quality === 8 || row.snowfall_24h_quality === 5))
        .sort((a, b) => b.snowfall_24h! - a.snowfall_24h! || a.id.localeCompare(b.id));
    const eligible = candidates.length;
    const url = this.base + (id ? '/regions/' + id : '') + '/rankings/snowfall/24h';
    let rank = 0;
    return {
      rows: candidates.slice(0, limit).map((row, index) => {
        if (index === 0 || row.snowfall_24h !== candidates[index - 1].snowfall_24h) rank = index + 1;
        return { rank, station: this.station(row), observation: observation(row, hour, this.now) };
      }),
      observedAt: stamp(hour), total, excluded: total - eligible, eligible,
      source, url: url + (limit === 20 ? '' : '?limit=' + limit),
    };
  }
}
