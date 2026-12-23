import { type SnowfallHours, snowfallOffset } from '../jma/snowfall-periods.ts';
import { jma as source } from '../jma/source.ts';
import { normalizeAreaInput } from '../stations/regions.ts';
import { integer, type QueryContext } from './context.ts';
import {
  defaultNearbyRadiusKm,
  defaultNearbySnowLimit,
  defaultSnowfallHours,
  maxNearbyRadiusKm,
  maxResultLimit,
  nearbySnowPath,
} from './defaults.ts';
import { citationUrl, within } from './discovery.ts';
import { maxStationQueryLength, normalizeStationQuery } from './filters.ts';
import { lookup, placeAt } from './place-index.ts';
import type { Metric, Observation, Station } from './readings.ts';
import { stationSnapshots } from './snapshots.ts';
import { nearby } from './stations.ts';

const catalogs = 'https://github.com/codemountains/powdercrawl/blob/main/data/';
export const placeSources = {
  mountain: catalogs + 'mountains/LICENSE',
  ski_resort: catalogs + 'ski-resorts/LICENSE',
  license: 'https://creativecommons.org/licenses/by/4.0/',
} as const;

export const placeKinds = ['mountain', 'ski_resort'] as const;
export type PlaceKind = (typeof placeKinds)[number];

export interface NearbySnowOptions {
  query?: string;
  /** Limits a name search to one kind of place. */
  kind?: PlaceKind;
  placeId?: string;
  point?: 'upper' | 'base';
  hours?: SnowfallHours;
  radiusKm?: number;
  limit?: number;
  offset?: number;
}

export interface SnowPlace {
  id: string;
  kind: PlaceKind;
  name: string;
  location: string;
  latitude: number;
  longitude: number;
  elevation: number | null;
  point: 'summit' | 'representative' | 'upper' | 'base';
  estimated: boolean;
  url: string;
}

export interface NearbySnowResult {
  status: 'not_found' | 'candidates' | 'no_stations' | 'observations';
  query: string | null;
  place: SnowPlace | null;
  candidates: SnowPlace[];
  candidateTotal: number;
  offset: number;
  rows: { station: Station; distanceKm: number; observation: Observation; snowfall: Metric }[];
  total: number;
  observedAt: string | null;
  hours: SnowfallHours;
  radiusKm: number;
  limit: number;
  suggestedRadiusKm: number | null;
  placeSources: typeof placeSources;
  url: string;
  source: string;
}

export async function nearbySnow(
  q: QueryContext,
  {
    query: input,
    kind,
    placeId,
    point,
    hours = defaultSnowfallHours,
    radiusKm = defaultNearbyRadiusKm,
    limit = defaultNearbySnowLimit,
    offset = 0,
  }: NearbySnowOptions,
): Promise<NearbySnowResult> {
  if ((input === undefined) === (placeId === undefined)) throw new RangeError('Pass either query or place_id.');
  const query = input === undefined ? null : normalizeStationQuery(input);
  const key = normalizeAreaInput(query ?? '');
  if (input !== undefined && !key)
    throw new RangeError(`Enter a place name of 1 to ${maxStationQueryLength} characters.`);
  if (kind !== undefined && (placeId !== undefined || !placeKinds.includes(kind)))
    throw new RangeError('Invalid place kind.');
  if (point !== undefined && point !== 'upper' && point !== 'base') throw new RangeError('Invalid ski resort point.');
  integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
  if (placeId !== undefined && offset) throw new RangeError('Offset only applies to a name search.');
  integer(limit, 1, maxResultLimit, 'limit');
  if (!within(radiusKm, 0, maxNearbyRadiusKm) || !radiusKm) throw new RangeError('Invalid radius');
  snowfallOffset(hours);

  const matches = lookup(key, placeId, offset, kind);
  const path = q.base + nearbySnowPath;
  const settings = {
    period_hours: hours === defaultSnowfallHours ? undefined : hours,
    radius_km: radiusKm === defaultNearbyRadiusKm ? undefined : radiusKm,
    limit: limit === defaultNearbySnowLimit ? undefined : limit,
  };
  function destination(index: number): SnowPlace {
    const place = placeAt(index, q.lang, point);
    const url = citationUrl(path, {
      place_id: place.id,
      point: place.point === 'base' ? 'base' : undefined,
      ...settings,
    });
    return { ...place, url };
  }

  const common = { query, radiusKm, limit, hours, placeSources, source };
  if (matches.selected === undefined) {
    const url = citationUrl(path, {
      q: query!,
      kind,
      point: point === 'base' ? point : undefined,
      ...settings,
      offset: offset || undefined,
    });
    return {
      ...common,
      status: matches.total ? 'candidates' : 'not_found',
      place: null,
      candidates: matches.candidates.map(destination),
      candidateTotal: matches.total,
      offset,
      rows: [],
      total: 0,
      observedAt: null,
      suggestedRadiusKm: null,
      url,
    };
  }

  const place = destination(matches.selected);
  if (point && place.kind === 'mountain') throw new RangeError('Omit point for a mountain.');
  const { stations, total } = await nearby(q, {
    latitude: place.latitude,
    longitude: place.longitude,
    element: 'snow_depth',
    radiusKm,
    limit,
  });
  const result = { ...common, place, candidates: [], candidateTotal: 0, offset: 0, total, url: place.url };
  if (!total) {
    const suggestedRadiusKm = radiusKm < maxNearbyRadiusKm ? Math.min(radiusKm * 2, maxNearbyRadiusKm) : null;
    return { ...result, status: 'no_stations', rows: [], observedAt: null, suggestedRadiusKm };
  }
  const readings = await stationSnapshots(
    q,
    'nearbySnow',
    stations.map(({ station }) => station.id),
    hours,
  );
  const rows = stations.map(({ station, distanceKm }) => ({ ...readings.get(station.id)!, distanceKm }));
  return {
    ...result,
    status: 'observations',
    rows,
    observedAt: rows[0].observation.observedAt,
    suggestedRadiusKm: null,
  };
}
