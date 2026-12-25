import { type Place, searchPlaces } from '@powdercrawl/snow-data/query';
import { maxRegionLength } from '@powdercrawl/snow-data/query/filters';
import { normalizeAreaInput } from '@powdercrawl/snow-data/stations/regions';
import type { Env } from '../env';
import { type Locale, localPath } from '../web/model';
import { numericParam } from '../web/pages/params';
import { containingAreas } from './geometry';
import { areas, type Bulletin, type Region, ratings } from './provider';

export const avalanchePath = '/avalanche';

export interface Selection {
  region?: string;
  query?: string;
  place_id?: string;
  point?: 'upper' | 'base';
  latitude?: number;
  longitude?: number;
  offset?: number;
}

export interface RegionLink {
  code: string;
  name: string;
  url: string;
}

export interface SearchResult {
  status: 'regions' | 'candidates' | 'not_found' | 'outside' | 'ambiguous' | 'unavailable' | 'no_bulletin' | 'ok';
  url: string;
  regions: RegionLink[];
  region?: RegionLink;
  place?: Place;
  coordinates?: { latitude: number; longitude: number };
  candidates: (Place & { url: string })[];
  nextUrl?: string;
  bulletin?: Bulletin;
}

export function webEnabled(env: Env) {
  return env.AVALANCHE_WEB_ENABLED === 'true';
}

export function appEnabled(env: Env) {
  return webEnabled(env) && env.AVALANCHE_APP_ENABLED === 'true';
}

const parameters = new Set(['region', 'query', 'place_id', 'point', 'latitude', 'longitude', 'offset']);

export function parseSelection(params: URLSearchParams): Selection {
  for (const key of params.keys()) {
    if (key.startsWith('utm_')) continue;
    if (!parameters.has(key) || params.getAll(key).length !== 1) throw new RangeError('Invalid search parameter.');
  }
  const point = params.get('point') ?? undefined;
  if (point !== undefined && point !== 'upper' && point !== 'base') throw new RangeError('Invalid ski resort point.');
  return {
    region: params.get('region') ?? undefined,
    query: params.get('query') ?? undefined,
    place_id: params.get('place_id') ?? undefined,
    point,
    latitude: numericParam(params, 'latitude'),
    longitude: numericParam(params, 'longitude'),
    offset: numericParam(params, 'offset'),
  };
}

function validate({ query, place_id, region, point, latitude, longitude, offset = 0 }: Selection) {
  const coordinates = latitude !== undefined || longitude !== undefined;
  if (
    coordinates &&
    !(
      latitude !== undefined &&
      longitude !== undefined &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      Math.abs(latitude) <= 90 &&
      Math.abs(longitude) <= 180
    )
  )
    throw new RangeError('Pass a valid latitude and longitude.');
  if ([query, place_id, region, coordinates ? true : undefined].filter((x) => x !== undefined).length > 1)
    throw new RangeError('Use only one of region, query, place_id or coordinates.');
  if (region !== undefined && (region.length > maxRegionLength || !normalizeAreaInput(region)))
    throw new RangeError('Enter a region name or code.');
  if (point !== undefined && query === undefined && !place_id) throw new RangeError('Use point with a ski resort.');
  if (offset !== 0 && query === undefined) throw new RangeError('Use offset with a name search.');
}

function approved(list: string | undefined) {
  return new Set(
    list
      ?.split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
}

export function approvedPlace(env: Env, place: Place) {
  return place.kind === 'mountain' || approved(env.AVALANCHE_RESORT_IDS).has(place.id);
}

export function destinationUrl(base: string, place: Place) {
  const url = new URL(base);
  url.searchParams.set('place_id', place.id);
  if (place.point === 'base') url.searchParams.set('point', 'base');
  return url.href;
}

export async function search(env: Env, origin: string, lang: Locale, input: Selection): Promise<SearchResult> {
  const base = new URL(localPath(avalanchePath, lang), origin).href;
  const result: SearchResult = { status: 'unavailable', url: base, regions: [], candidates: [] };
  if (!webEnabled(env)) return result;
  validate(input);
  const regionCodes = approved(env.AVALANCHE_REGION_CODES);
  if (!regionCodes.size) return result;
  const { query, place_id, point, offset = 0, region, latitude, longitude } = input;
  if (query !== undefined || place_id !== undefined) {
    const resorts = approved(env.AVALANCHE_RESORT_IDS);
    const matches = searchPlaces(
      lang,
      { query, placeId: place_id, point, offset },
      (id, kind) => kind === 'mountain' || resorts.has(id),
    );
    if (!matches.place) {
      const url = new URL(base);
      url.searchParams.set('query', matches.query!);
      if (point) url.searchParams.set('point', point);
      if (offset) url.searchParams.set('offset', String(offset));
      result.url = url.href;
      result.candidates = matches.candidates.map((place) => ({ ...place, url: destinationUrl(base, place) }));
      const end = offset + matches.candidates.length;
      if (end < matches.total) {
        url.searchParams.set('offset', String(end));
        result.nextUrl = url.href;
      }
      result.status = result.candidates.length || result.nextUrl ? 'candidates' : 'not_found';
      return result;
    }
    if (!approvedPlace(env, matches.place)) return { ...result, status: 'not_found' };
    result.place = matches.place;
    result.url = destinationUrl(base, matches.place);
  }
  if (latitude !== undefined && longitude !== undefined) result.coordinates = { latitude, longitude };
  const location = result.place ?? result.coordinates;
  // A new resort or bulletin region must not go live merely because a catalog changed.
  const [allReports, shapes] = await Promise.all([ratings(env, Date.now()), location ? areas(env) : null]);
  if (!allReports?.length) return result;
  const reports = allReports.filter((report) => regionCodes.has(report.code));
  if (!reports.length) return result;
  function link(report: Region): RegionLink {
    return {
      code: report.code,
      name: lang === 'ja' ? report.name_ja : report.name_en,
      url: base + '?' + new URLSearchParams({ region: report.code }),
    };
  }
  if (!location && region === undefined) return { ...result, status: 'regions', regions: reports.map(link) };

  let matches: Region[];
  if (location) {
    if (
      !shapes?.length ||
      reports.length !== regionCodes.size ||
      reports.some((report) => !shapes.some((shape) => shape.code === report.code))
    ) {
      return { ...result, regions: reports.map(link) };
    }
    const hits = containingAreas(shapes, location);
    if (hits.codes.size === 0) return { ...result, status: 'outside' };
    matches = reports.filter((report) => hits.codes.has(report.code));
    if (matches.length !== hits.codes.size) return result;
    if (hits.onBoundary || matches.length > 1) return { ...result, status: 'ambiguous', regions: matches.map(link) };
  } else {
    const key = normalizeAreaInput(region!);
    matches = reports.filter((report) =>
      [report.code, report.name_ja, report.name_en].some((name) => normalizeAreaInput(name) === key),
    );
    if (!matches.length) {
      const partial = reports.filter((report) =>
        [report.name_ja, report.name_en].some((name) => normalizeAreaInput(name).includes(key)),
      );
      if (!partial.length) return { ...result, status: 'not_found', regions: reports.map(link) };
      return { ...result, status: 'regions', regions: partial.map(link) };
    }
    if (matches.length > 1) return { ...result, status: 'regions', regions: matches.map(link) };
  }
  const report = matches[0];
  result.region = link(report);
  // A shareable URL must not expose the coordinates supplied by the caller.
  if (!result.place) result.url = result.region.url;
  const bulletin = report.avalanche_information;
  if (!bulletin || Date.now() >= Date.parse(bulletin.expires_at)) return { ...result, status: 'no_bulletin' };
  return { ...result, status: 'ok', bulletin };
}
