import { jma as source } from '../jma/source.ts';
import { masterSource, type StationRecord } from '../stations/master.ts';
import { areaByName, stationAreaIds } from '../stations/regions.ts';
import { areaFilter, areaId, integer, type QueryContext } from './context.ts';
import { defaultNearbyRadiusKm, defaultResultLimit, maxNearbyRadiusKm, maxResultLimit } from './defaults.ts';
import { citationUrl, distanceKm, within } from './discovery.ts';
import { normalizeStationQuery } from './filters.ts';
import { formatJstHour, jstTimestamp } from './hourly-time.ts';
import { nearbyWeatherMatches, nearbyWeatherWindow } from './nearby-weather.ts';
import type { Station } from './readings.ts';

const minKmPerLatitudeDegree = 110;

function queryKana(input: string) {
  return input.replace(/[ぁ-ゖ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 0x60));
}

export type StationElement = 'snow_depth' | 'precipitation' | 'temperature' | 'wind';
export type StationFilters = { query?: string; region?: string; element?: StationElement };
const activeStations = ' FROM stations s WHERE s.is_active=1';

function elementCondition(element?: StationElement) {
  if (element === 'snow_depth') return ' AND s.snow_id IS NOT NULL';
  if (element === 'precipitation' || element === 'temperature' || element === 'wind') {
    return ` AND EXISTS (SELECT 1 FROM json_each(s.elements) WHERE value='${element}')`;
  }
  if (element !== undefined) throw new RangeError('Unknown station element');
  return '';
}

function stationFilter({ query = '', region, element }: StationFilters) {
  const text = normalizeStationQuery(query);
  if (text === null) throw new RangeError('Search text is too long');
  const regionId = areaId(region);
  const params: string[] = [];
  let where = activeStations + elementCondition(element);
  if (text) {
    params.push(text, queryKana(text), areaByName(text)?.id ?? '');
    where += ` AND (instr(s.id,?1)>0 OR instr(s.name,?1)>0 OR instr(s.kana,?2)>0
      OR instr(lower(s.name_en),lower(?1))>0 OR instr(s.address,?1)>0
      OR s.prefecture_id=?3 OR s.region_id=?3)`;
  }
  const area = areaFilter(regionId, params.length + 1);
  return { where: where + area.sql, params: [...params, ...area.params], text, regionId };
}

export async function listStations(q: QueryContext, filters: StationFilters = {}) {
  const { where, params, text, regionId } = stationFilter(filters);
  const sql = 'SELECT s.*' + where + ' ORDER BY s.id';
  if (!text && !regionId && !filters.element) {
    const rows = await q.read<StationRecord>('search', sql, params);
    return { stations: rows.map((row) => q.station(row)), nationwideTotal: rows.length };
  }
  // Read both counts from the same snapshot, even when the filter matches no stations.
  const [matches, nationwide] = await q.batch<StationRecord & { total: number }>('search', (db) => [
    db.prepare(sql).bind(...params),
    db.prepare('SELECT COUNT(*) AS total' + activeStations),
  ]);
  return { stations: matches.results.map((row) => q.station(row)), nationwideTotal: nationwide.results[0].total };
}

export async function searchStations(
  q: QueryContext,
  { limit = defaultResultLimit, offset = 0, ...filters }: StationFilters & { limit?: number; offset?: number } = {},
) {
  integer(limit, 1, maxResultLimit, 'limit');
  integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const { where, params, text, regionId } = stationFilter(filters);
  let page: StationRecord[];
  let total: number;
  if (text) {
    const matches = await q.read<StationRecord>('search', 'SELECT s.*' + where + ' ORDER BY s.id', params);
    total = matches.length;
    page = matches.slice(offset, offset + limit);
  } else {
    const result = await q.batch<StationRecord & { total: number }>('search', (db) => [
      db.prepare('SELECT COUNT(*) AS total' + where).bind(...params),
      db.prepare('SELECT s.*' + where + ' ORDER BY s.id LIMIT ? OFFSET ?').bind(...params, limit, offset),
    ]);
    total = result[0].results[0].total;
    page = result[1].results;
  }
  const url = new URL(q.base + '/stations');
  if (text) url.searchParams.set('q', text);
  if (regionId) url.searchParams.set('region', regionId);
  if (filters.element) url.searchParams.set('element', filters.element);
  return { total, stations: page.map((row) => q.station(row)), url: url.href, source };
}

export async function stationIds(q: QueryContext) {
  const rows = await q.read<{ id: string }>('stationIds', 'SELECT id FROM stations WHERE is_active=1 ORDER BY id');
  return rows.map((row) => row.id);
}

export async function regions(q: QueryContext) {
  const rows = await q.read<{ region_id: string; prefecture_id: string; count: number; snow: number }>(
    'regions',
    'SELECT region_id,prefecture_id,COUNT(*) AS count,COUNT(snow_id) AS snow FROM stations WHERE is_active=1 GROUP BY prefecture_id,region_id',
  );
  const counts = new Map<string, { count: number; snowCount: number }>();
  for (const row of rows) {
    for (const id of stationAreaIds(row.region_id, row.prefecture_id)) {
      const previous = counts.get(id);
      counts.set(id, { count: (previous?.count ?? 0) + row.count, snowCount: (previous?.snowCount ?? 0) + row.snow });
    }
  }
  return [...counts].map(([id, count]) => ({ id, name: areaByName(id)![q.lang], ...count }));
}

export async function snowAreas(q: QueryContext) {
  // ORDER BY id lets SQLite scan only the partial index of active snow stations.
  const rows = await q.read<{ region_id: string; prefecture_id: string }>(
    'snowAreas',
    'SELECT DISTINCT region_id,prefecture_id FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id',
  );
  return new Set(rows.flatMap((row) => [...stationAreaIds(row.region_id, row.prefecture_id)]));
}

type Position = Pick<Station, 'latitude' | 'longitude'>;

function byDistance<T extends Position & Pick<Station, 'id' | 'sensorSites'>>(
  stations: T[],
  { latitude, longitude }: Position,
  radiusKm: number,
  sensor?: 'temperature' | 'wind',
) {
  return stations
    .map((station) => {
      const site = sensor ? (station.sensorSites?.[sensor] ?? station) : station;
      return { station, distanceKm: distanceKm(latitude, longitude, site.latitude, site.longitude) };
    })
    .filter((item) => item.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm || a.station.id.localeCompare(b.station.id))
    .map((item) => ({ station: item.station, distanceKm: Math.round(item.distanceKm * 1000) / 1000 }));
}

export async function nearestSnowStations(q: QueryContext, points: readonly Position[], radiusKm: number) {
  // One read of the active snow index for all destinations, followed by one snapshot of the chosen stations.
  const sites = await q.read<Position & { id: string }>(
    'nearby',
    'SELECT id, latitude, longitude FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id',
  );
  return points.map((point) => byDistance(sites, point, radiusKm)[0]);
}

export async function nearby(
  q: QueryContext,
  {
    latitude,
    longitude,
    element,
    weatherFromJst,
    weatherToJst,
    radiusKm = defaultNearbyRadiusKm,
    limit = defaultResultLimit,
  }: {
    latitude: number;
    longitude: number;
    element?: StationElement;
    weatherFromJst?: string;
    weatherToJst?: string;
    radiusKm?: number;
    limit?: number;
  },
) {
  if (!within(latitude, -90, 90) || !within(longitude, -180, 180)) throw new RangeError('Invalid coordinates');
  if (!within(radiusKm, 0, maxNearbyRadiusKm) || radiusKm === 0) throw new RangeError('Invalid radius');
  integer(limit, 1, maxResultLimit, 'limit');
  const window = nearbyWeatherWindow(weatherFromJst, weatherToJst, q.now);
  const latitudeSpan = radiusKm / minKmPerLatitudeDegree;
  const sensor = element === 'temperature' || element === 'wind' ? element : undefined;
  const sensorLatitude = sensor
    ? `coalesce(json_extract(s.sensor_sites,'$.${sensor}.latitude'),s.latitude)`
    : 's.latitude';
  const rows = await q.read<StationRecord>(
    'nearby',
    `SELECT s.* FROM stations s WHERE s.is_active=1 AND ${sensorLatitude} BETWEEN ?1 AND ?2` +
      elementCondition(element),
    [latitude - latitudeSpan, latitude + latitudeSpan],
  );
  const nearby = byDistance(
    rows.map((row) => q.station(row)),
    { latitude, longitude },
    radiusKm,
    sensor,
  );
  const weather =
    window &&
    (await nearbyWeatherMatches(
      q,
      nearby.map(({ station }) => station.id),
      window,
    ));
  const matched = weather ? nearby.filter(({ station }) => weather.has(station.id)) : nearby;
  const url = citationUrl(q.base + '/stations/nearby', {
    latitude,
    longitude,
    element,
    weather_from_jst: window && formatJstHour(window.start),
    weather_to_jst: window && weatherToJst !== undefined ? formatJstHour(window.end) : undefined,
    radius_km: radiusKm === defaultNearbyRadiusKm ? undefined : radiusKm,
    limit: limit === defaultResultLimit ? undefined : limit,
  });
  return {
    stations: matched.slice(0, limit).map((item) => ({
      ...item,
      ...(weather && { weatherMatch: weather.get(item.station.id)! }),
    })),
    total: matched.length,
    ...(window && {
      weatherWindow: {
        from: jstTimestamp(window.start),
        to: jstTimestamp(window.end),
        requestedHours: window.requestedHours,
      },
    }),
    source: masterSource,
    url,
  };
}
