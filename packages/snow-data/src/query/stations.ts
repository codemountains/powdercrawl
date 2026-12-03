import { jma as source } from '../jma/source.ts';
import { areaByName } from '../stations/regions.ts';
import { masterSource, type StationRecord } from '../stations/master.ts';
import { normalizeStationQuery } from './filters.ts';
import { citationUrl, distanceKm, within } from './discovery.ts';
import { defaultNearbyRadiusKm, defaultResultLimit, maxNearbyRadiusKm, maxResultLimit } from './defaults.ts';
import { areaFilter, areaId, integer, type QueryContext } from './context.ts';

function queryKana(input: string) {
  return input.replace(/[ぁ-ゖ]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0x60));
}

export type StationFilters = { query?: string; region?: string };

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

export async function listStations(q: QueryContext, filters: StationFilters = {}) {
  const { where, params } = stationFilter(filters);
  const rows = await q.read<StationRecord>('search', 'SELECT s.*' + where + ' ORDER BY s.id', params);
  return rows.map(row => q.station(row));
}

export async function searchStations(q: QueryContext, { limit = defaultResultLimit, offset = 0, ...filters }: StationFilters & { limit?: number; offset?: number } = {}) {
  integer(limit, 1, maxResultLimit, 'limit');
  integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const { where, params, text, regionId } = stationFilter(filters);
  const result = await q.db.batch<StationRecord & { total: number }>([
    q.db.prepare('SELECT COUNT(*) AS total' + where).bind(...params),
    q.db.prepare('SELECT s.*' + where + ' ORDER BY s.id LIMIT ? OFFSET ?').bind(...params, limit, offset),
  ]);
  q.record('search', result);
  const url = new URL(q.base + '/stations');
  if (text) url.searchParams.set('q', text);
  if (regionId) url.searchParams.set('region', regionId);
  return { total: result[0].results[0].total, stations: result[1].results.map(row => q.station(row)), url: url.href, source };
}

export async function stationIds(q: QueryContext) {
  const rows = await q.read<{ id: string }>('stationIds', 'SELECT id FROM stations WHERE active=1 ORDER BY id');
  return rows.map(row => row.id);
}

export async function regions(q: QueryContext) {
  const rows = await q.read<{ region_id: string; prefecture_id: string; count: number }>('regions',
    'SELECT region_id,prefecture_id,COUNT(*) AS count FROM stations WHERE active=1 GROUP BY prefecture_id,region_id');
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const id of new Set([row.region_id, row.prefecture_id])) counts.set(id, (counts.get(id) ?? 0) + row.count);
  }
  return [...counts].map(([id, count]) => ({ id, name: areaByName(id)![q.lang], count }));
}

export async function nearby(q: QueryContext, { latitude, longitude, radiusKm = defaultNearbyRadiusKm, limit = defaultResultLimit }: {
  latitude: number; longitude: number; radiusKm?: number; limit?: number;
}) {
  if (!within(latitude, -90, 90) || !within(longitude, -180, 180)) throw new RangeError('Invalid coordinates');
  if (!within(radiusKm, 0, maxNearbyRadiusKm) || radiusKm === 0) throw new RangeError('Invalid radius');
  integer(limit, 1, maxResultLimit, 'limit');
  // Any meridional degree exceeds 110 km; this range includes every station in the circle.
  const latitudeSpan = radiusKm / 110;
  const rows = await q.read<StationRecord>('nearby',
    'SELECT * FROM stations WHERE active=1 AND latitude BETWEEN ?1 AND ?2',
    [latitude - latitudeSpan, latitude + latitudeSpan]);
  const nearby = rows.map(row => ({ row, distanceKm: distanceKm(latitude, longitude, row.latitude, row.longitude) }))
    .filter(item => item.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm || a.row.id.localeCompare(b.row.id));
  const url = citationUrl(q.base + '/stations/nearby', {
    latitude, longitude, radius_km: radiusKm === defaultNearbyRadiusKm ? undefined : radiusKm,
    limit: limit === defaultResultLimit ? undefined : limit,
  });
  return { stations: nearby.slice(0, limit).map(item => ({
    station: q.station(item.row), distanceKm: Math.round(item.distanceKm * 1000) / 1000,
  })), total: nearby.length, source: masterSource, url };
}
