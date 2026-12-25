import { type SnowfallHours, snowfallOffset } from '../jma/snowfall-periods.ts';
import { jma as source } from '../jma/source.ts';
import { type Language, normalizeAreaInput, prefectures } from '../stations/regions.ts';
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
import { indexForId, localityAt, lookup, placeAt, rowsByPrefecture } from './place-index.ts';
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

export interface Place {
  id: string;
  kind: PlaceKind;
  name: string;
  location: string;
  latitude: number;
  longitude: number;
  elevation: number | null;
  point: 'summit' | 'representative' | 'upper' | 'base';
  estimated: boolean;
}

/** A place in the list of one prefecture. */
export interface ListedPlace extends Place {
  /** The location without that prefecture, or in full when the place spans others as well. */
  locality: string;
}

export interface SnowPlace extends Place {
  url: string;
}

function nearbySettings(hours: SnowfallHours, radiusKm: number, limit: number) {
  return {
    period_hours: hours === defaultSnowfallHours ? undefined : hours,
    radius_km: radiusKm === defaultNearbyRadiusKm ? undefined : radiusKm,
    limit: limit === defaultNearbySnowLimit ? undefined : limit,
  };
}

export function nearbySnowUrl(base: string, place: Place, hours: SnowfallHours, radiusKm: number, limit: number) {
  return citationUrl(base + nearbySnowPath, {
    place_id: place.id,
    point: place.point === 'base' ? 'base' : undefined,
    ...nearbySettings(hours, radiusKm, limit),
  });
}

function validatePoint(point?: string): asserts point is 'upper' | 'base' | undefined {
  if (point !== undefined && point !== 'upper' && point !== 'base') throw new RangeError('Invalid ski resort point.');
}

function selectedPlace(index: number, lang: Language, point?: 'upper' | 'base'): Place {
  const place = placeAt(index, lang, point);
  if (point && place.kind === 'mountain') throw new RangeError('Omit point for a mountain.');
  return place;
}

/** Resolve a catalog ID without reading observations or looking up nearby stations. */
export function resolvePlace(placeId: string, lang: Language, point?: string): Place {
  validatePoint(point);
  return selectedPlace(indexForId(placeId), lang, point);
}

/**
 * The number of places of a kind, and of those in each prefecture that has any, from north to south.
 * A mountain on a border counts in every prefecture it spans, so the prefectures add up to more than the total.
 */
export function placeDirectory(kind: PlaceKind) {
  const rows = rowsByPrefecture(kind);
  return {
    total: new Set([...rows.values()].flat()).size,
    prefectures: [...prefectures.values()].flatMap(({ id, regionId }) => {
      const count = rows.get(id)?.length;
      return count ? [{ id, regionId, count }] : [];
    }),
  };
}

/** Every place of a kind in one prefecture, from the catalog alone: mountains from the highest, resorts by municipality. */
export function listPlaces(
  lang: Language,
  kind: PlaceKind,
  prefectureId: string,
  point?: 'upper' | 'base',
): ListedPlace[] {
  const places = (rowsByPrefecture(kind).get(prefectureId) ?? []).map((i) => ({
    ...selectedPlace(i, lang, point),
    locality: localityAt(i, lang),
  }));
  if (kind === 'mountain') return places.sort((a, b) => (b.elevation ?? -Infinity) - (a.elevation ?? -Infinity));
  // Resort IDs mostly follow the municipality codes. Sorting brings the exceptions next to their neighbors.
  const locations = [...new Set(places.map((place) => place.location))];
  return places.sort((a, b) => locations.indexOf(a.location) - locations.indexOf(b.location));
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

/** Shared by nearby observations and avalanche area lookup. Resolves only catalog data. */
export function searchPlaces(
  lang: Language,
  {
    query: input,
    kind,
    placeId,
    point,
    offset = 0,
  }: Pick<NearbySnowOptions, 'query' | 'kind' | 'placeId' | 'point' | 'offset'>,
  includeCandidate?: (id: string, kind: PlaceKind) => boolean,
) {
  if ((input === undefined) === (placeId === undefined)) throw new RangeError('Pass either query or place_id.');
  const query = input === undefined ? null : normalizeStationQuery(input);
  const key = normalizeAreaInput(query ?? '');
  if (input !== undefined && !key)
    throw new RangeError(`Enter a place name of 1 to ${maxStationQueryLength} characters.`);
  if (kind !== undefined && (placeId !== undefined || !placeKinds.includes(kind)))
    throw new RangeError('Invalid place kind.');
  validatePoint(point);
  integer(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
  if (placeId !== undefined && offset) throw new RangeError('Offset only applies to a name search.');
  const matches = lookup(key, placeId, offset, { kind, point }, includeCandidate);
  return {
    query,
    place: matches.selected === undefined ? null : selectedPlace(matches.selected, lang, point),
    candidates: matches.candidates.map((i) => placeAt(i, lang, point)),
    total: matches.total,
  };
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
  const {
    query,
    place,
    candidates,
    total: candidateTotal,
  } = searchPlaces(q.lang, { query: input, kind, placeId, point, offset });
  integer(limit, 1, maxResultLimit, 'limit');
  if (!within(radiusKm, 0, maxNearbyRadiusKm) || !radiusKm) throw new RangeError('Invalid radius');
  snowfallOffset(hours);

  function destination(place: Place): SnowPlace {
    return { ...place, url: nearbySnowUrl(q.base, place, hours, radiusKm, limit) };
  }

  const common = { query, radiusKm, limit, hours, placeSources, source };
  if (!place) {
    const url = citationUrl(q.base + nearbySnowPath, {
      q: query!,
      kind,
      point,
      ...nearbySettings(hours, radiusKm, limit),
      offset: offset || undefined,
    });
    return {
      ...common,
      status: candidateTotal ? 'candidates' : 'not_found',
      place: null,
      candidates: candidates.map(destination),
      candidateTotal,
      offset,
      rows: [],
      total: 0,
      observedAt: null,
      suggestedRadiusKm: null,
      url,
    };
  }

  const destinationPlace = destination(place);
  const { stations, total } = await nearby(q, {
    latitude: place.latitude,
    longitude: place.longitude,
    element: 'snow_depth',
    radiusKm,
    limit,
  });
  const result = {
    ...common,
    place: destinationPlace,
    candidates: [],
    candidateTotal: 0,
    offset: 0,
    total,
    url: destinationPlace.url,
  };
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
