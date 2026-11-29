import { HOUR, sourceUrl } from '../ingest/csv';
import { areaByName, type Language } from './regions';
import type { StationRecord } from './master';

const source = 'https://www.data.jma.go.jp/stats/data/mdrr/';
const retention = 336 * HOUR;
const observedColumns = `o.observed_at,o.fetched_at,o.published_at,o.snow_depth,o.snow_depth_quality,
  o.snow_depth_status,o.snowfall_24h,o.snowfall_24h_quality,o.snowfall_24h_status`;
const reference = `WITH ref AS (SELECT MAX(observed_at) AS hour FROM observations
  WHERE observed_at > ?1 AND observed_at <= ?2)`;

export interface Station {
  id: string; name: string; kana: string; nameEn: string; address: string;
  latitude: number; longitude: number; elevation: number;
  regionId: string; region: string; prefectureId: string; prefecture: string; url: string;
}
export type Freshness = 'fresh' | 'delayed' | 'stale' | 'missing' | 'out_of_season' | 'not_observed';
export type MetricState = 'observed' | 'missing' | 'out_of_season' | 'not_observed' | 'no_phenomenon';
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
const stamp = (epoch: number | null | undefined) => epoch == null ? null : new Date(epoch).toISOString();

function metric(kind: 'snc' | 'sndall', value: number | null, quality: number | null,
  status: Status, hour: number | null, now: number, hasRow: boolean): Metric {
  const state = status ?? (value === null ? 'missing' : 'observed');
  let freshness: Freshness;
  if (state === 'out_of_season' || state === 'not_observed' || state === 'missing') freshness = state;
  else if (hour === null) freshness = 'missing';
  else if (now - hour <= 90 * 60_000) freshness = 'fresh';
  else if (now - hour <= 120 * 60_000) freshness = 'delayed';
  else freshness = 'stale';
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

function integer(value: number, min: number, max: number, field: string) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${field}`);
  return value;
}
function areaId(region?: string) {
  if (region == null || /^(全国|日本|japan|all)$/i.test(region.trim())) return undefined;
  const area = areaByName(region);
  if (!area || region.length > 100) throw new RangeError('Unknown region');
  return area.id;
}
function areaFilter(regionId: string | undefined, param: number) {
  return regionId ? ` AND (s.region_id=?${param} OR s.prefecture_id=?${param})` : '';
}

function queryKana(input: string) {
  return input.replace(/[ぁ-ゖ]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0x60));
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

  async search({ query = '', region, limit = 20, offset = 0 }: {
    query?: string; region?: string; limit?: number; offset?: number;
  } = {}) {
    integer(limit, 1, 100, 'limit');
    integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
    if (query.length > 100) throw new RangeError('Search text is too long');
    const text = query.trim().normalize('NFKC');
    const regionId = areaId(region);
    const params: unknown[] = [];
    let where = ' FROM stations s WHERE s.active=1';
    if (text) {
      params.push(text, queryKana(text), areaByName(text)?.id ?? '');
      where += ` AND (instr(s.id,?1)>0 OR instr(s.name,?1)>0 OR instr(s.kana,?2)>0
        OR instr(lower(s.name_en),lower(?1))>0 OR s.prefecture_id=?3 OR s.region_id=?3)`;
    }
    if (regionId) {
      params.push(regionId);
      where += areaFilter(regionId, params.length);
    }
    const result = await this.db.batch<StationRecord & { total: number }>([
      this.db.prepare('SELECT COUNT(*) AS total' + where).bind(...params),
      this.db.prepare('SELECT s.*' + where + ' ORDER BY s.id LIMIT ? OFFSET ?').bind(...params, limit, offset),
    ]);
    this.record('search', result);
    const url = new URL(this.base + '/stations');
    if (text) url.searchParams.set('q', text);
    if (regionId) url.searchParams.set('region', regionId);
    if (limit !== 20) url.searchParams.set('limit', String(limit));
    if (offset) url.searchParams.set('offset', String(offset));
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

  private async snapshot(operation: string, filter: string, id: string) {
    return this.read<Joined>(operation, `${reference}
      SELECT s.*, ${observedColumns},ref.hour FROM stations s CROSS JOIN ref
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at=ref.hour
      WHERE s.active=1 AND ${filter} ORDER BY s.id`, [this.now - retention, this.now, id]);
  }

  async latest(id: string) {
    const [row] = await this.snapshot('latest', 's.id=?3', id);
    if (!row) return null;
    const station = this.station(row);
    return { station, observation: observation(row, row.hour, this.now), source, url: station.url };
  }

  async region(id: string) {
    const area = areaByName(id);
    if (!area) return null;
    const rows = await this.snapshot('region', '(s.region_id=?3 OR s.prefecture_id=?3)', area.id);
    if (!rows.length) return null;
    return { stations: rows.map(row => ({ station: this.station(row), observation: observation(row, row.hour, this.now) })),
      observedAt: stamp(rows[0].hour), name: area[this.lang], source, url: this.base + '/regions/' + area.id };
  }

  async history(id: string, hours = 72) {
    integer(hours, 1, 336, 'hours');
    // Till :55, the previous full hour is the most recent scheduled publication.
    // Include an already-collected current hour, without anchoring the window to stale data.
    const expected = Math.floor((this.now - 55 * 60_000) / HOUR) * HOUR;
    const retainedAfter = this.now - retention;
    const endSql = 'max(?3,coalesce((SELECT max(observed_at) FROM observations WHERE observed_at<=?2),?3))';
    const sql = `WITH span AS (SELECT ${endSql} AS end_hour)
      SELECT s.*,span.end_hour AS hour,${observedColumns} FROM stations s CROSS JOIN span
      LEFT JOIN observations o ON o.station_id=s.id AND o.observed_at BETWEEN span.end_hour-?4 AND span.end_hour
      AND o.observed_at>?5 WHERE s.id=?1 AND s.active=1 ORDER BY o.observed_at`;
    const rows = await this.read<Joined>('history', sql, [id, this.now, expected, (hours - 1) * HOUR, retainedAfter]);
    if (!rows.length) return null;
    const station = this.station(rows[0]);
    const end = rows[0].hour!;
    const times = new Map(rows.filter(row => row.observed_at !== null).map(row => [row.observed_at, row]));
    const observations = [];
    for (let hour = end - (hours - 1) * HOUR; hour <= end; hour += HOUR) {
      if (hour > retainedAfter) observations.push(observation(times.get(hour), hour, this.now));
    }
    const available = [...times.keys()];
    return { station, hours, observations, availableFrom: stamp(available[0]), availableTo: stamp(available.at(-1)),
      source, url: station.url + '/hourly' + (hours === 72 ? '' : '?hours=' + hours) };
  }

  async rankings({ region, limit = 20 }: {region?: string; limit?: number} = {}) {
    integer(limit, 1, 100, 'limit');
    const id = areaId(region);
    const params: unknown[] = [this.now - retention, this.now];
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
    const candidates = hour === null || this.now - hour > 120 * 60_000 ? [] :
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
