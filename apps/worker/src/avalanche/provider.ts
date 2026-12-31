import { HOUR, JST, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import type { Env } from '../env';

export type Band = { level: number | null; color: string };
export type Bulletin = {
  announced_at: string;
  expires_at: string;
  url_ja: string;
  url_en: string;
  alpine: Band;
  treeline: Band;
  below_treeline: Band;
};
export type Region = { code: string; name_ja: string; name_en: string; avalanche_information: Bulletin | null };
export type Polygon = { type: 'Polygon'; coordinates: number[][][] };
export type MultiPolygon = { type: 'MultiPolygon'; coordinates: number[][][][] };
export type Area = { code: string; geometry: Polygon | MultiPolygon };

const scale = [
  { ja: '評価なし', en: 'No Rating', color: '#ffffff' },
  { ja: '低い', en: 'Low', color: '#50b848' },
  { ja: '留意', en: 'Moderate', color: '#fff200' },
  { ja: '警戒', en: 'Considerable', color: '#f7941e' },
  { ja: '高い', en: 'High', color: '#ed1c24' },
  { ja: '極めて高い', en: 'Extreme', color: '#231f20' },
] as const;

function rating(level: number | null) {
  if (level === null) return scale[0];
  if (!Number.isInteger(level) || level < 1 || level > 5) throw new RangeError('Invalid JAN level.');
  return scale[level];
}

export function levelName(level: number | null, lang: 'ja' | 'en'): string {
  return rating(level)[lang];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function code(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u.test(value)) throw new Error('Invalid JAN code.');
  return value;
}

export function isDetailUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/\S+$/i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    !url.port &&
    !url.username &&
    !url.password &&
    (url.hostname === 'nadare.jp' || url.hostname.endsWith('.nadare.jp')) &&
    !/^\/api(?:\/|$)/i.test(url.pathname)
  );
}

function band(value: unknown): Band {
  if (record(value)) {
    const { level, color } = value;
    if (
      (level === null || typeof level === 'number') &&
      typeof color === 'string' &&
      color.toLowerCase() === rating(level).color
    ) {
      return { level, color };
    }
  }
  throw new Error('Invalid JAN rating.');
}

export const janTimePattern = /^\d{4}-\d{2}-\d{2}T[012]\d:\d{2}(?::\d{2}(?:\.\d+)?)?\+09:00$/;

function jstTime(value: string) {
  const time = Date.parse(value);
  if (
    !janTimePattern.test(value) ||
    !Number.isFinite(time) ||
    new Date(time + JST).toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    throw new Error('Invalid JAN timestamp.');
  return time;
}

// until is when the visible state next changes: at issue for an early bulletin, at expiry for a current one.
function bulletin(value: unknown, now: number): { current: Bulletin | null; until: number } {
  if (value === null) return { current: null, until: Infinity };
  if (!record(value)) throw new Error('Invalid JAN bulletin.');
  const { announced_at, expires_at, url_ja, url_en } = value;
  if (typeof announced_at !== 'string' || typeof expires_at !== 'string') throw new Error('Missing JAN timestamp.');
  const issued = jstTime(announced_at);
  const expires = jstTime(expires_at);
  if (expires !== jstDayStart(issued) + 22 * HOUR || issued >= expires) throw new Error('Invalid JAN validity period.');
  if (now >= expires) return { current: null, until: Infinity };
  if (!isDetailUrl(url_ja) || !isDetailUrl(url_en)) throw new Error('Invalid JAN detail link.');
  const current = {
    announced_at,
    expires_at,
    url_ja,
    url_en,
    alpine: band(value.alpine),
    treeline: band(value.treeline),
    below_treeline: band(value.below_treeline),
  };
  // JAN can deliver a bulletin before its issue time. Withhold it without failing the other regions.
  return issued > now ? { current: null, until: issued } : { current, until: expires };
}

/** The regions as of now, and the earliest time a bulletin in the payload is issued or expires. */
export function parseRatings(
  payload: unknown,
  now: number,
  approved?: ReadonlySet<string>,
): { regions: Region[]; deadline: number } | null {
  try {
    // Accept a bare array or an envelope containing a single list of regions.
    const list = record(payload) && Object.keys(payload).length === 1 ? Object.values(payload)[0] : payload;
    if (!Array.isArray(list) || !list.length || !Number.isFinite(now)) return null;
    const regions: Region[] = [];
    let deadline = Infinity;
    const seen = new Set<string>();
    for (const row of list) {
      if (!record(row)) return null;
      const id = code(row.code);
      if (approved && !approved.has(id)) continue;
      const { name_ja, name_en } = row;
      if (
        seen.has(id) ||
        typeof name_ja !== 'string' ||
        !name_ja.trim() ||
        typeof name_en !== 'string' ||
        !name_en.trim()
      )
        return null;
      seen.add(id);
      const { current, until } = bulletin(row.avalanche_information, now);
      deadline = Math.min(deadline, until);
      regions.push({ code: id, name_ja, name_en, avalanche_information: current });
    }
    return { regions, deadline };
  } catch {
    return null;
  }
}

export async function ratings(env: Env, now: number, approved?: ReadonlySet<string>): Promise<Region[] | null> {
  try {
    const payload = await env.HEARTBEAT.avalanche('ratings', approved && [...approved]);
    return parseRatings(payload, now, approved)?.regions ?? null;
  } catch {
    return null;
  }
}

function ring(points: unknown): points is number[][] {
  if (!Array.isArray(points) || points.length < 4) return false;
  let twiceArea = 0;
  for (const [i, point] of points.entries()) {
    if (
      !Array.isArray(point) ||
      point.length < 2 ||
      point.length > 3 ||
      !point.every(Number.isFinite) ||
      Math.abs(point[0]) > 180 ||
      Math.abs(point[1]) > 90
    )
      return false;
    if (i) twiceArea += points[i - 1][0] * point[1] - points[i - 1][1] * point[0];
  }
  const first = points[0];
  const last = points[points.length - 1];
  return twiceArea !== 0 && first.length === last.length && first.every((n: number, i: number) => n === last[i]);
}

function polygon(value: unknown): value is number[][][] {
  return Array.isArray(value) && value.length > 0 && value.every(ring);
}

export function parseAreas(payload: unknown): Area[] | null {
  try {
    if (
      !record(payload) ||
      payload.type !== 'FeatureCollection' ||
      !Array.isArray(payload.features) ||
      !payload.features.length
    )
      return null;
    const result: Area[] = [];
    for (const feature of payload.features) {
      if (!record(feature) || feature.type !== 'Feature' || !record(feature.properties) || !record(feature.geometry))
        return null;
      const id = code(feature.properties.code);
      const { type, coordinates } = feature.geometry;
      if (type === 'Polygon' && polygon(coordinates)) {
        result.push({ code: id, geometry: { type, coordinates } });
      } else if (
        type === 'MultiPolygon' &&
        Array.isArray(coordinates) &&
        coordinates.length &&
        coordinates.every(polygon)
      ) {
        result.push({ code: id, geometry: { type, coordinates } });
      } else return null;
    }
    return result;
  } catch {
    return null;
  }
}

export async function areas(env: Env): Promise<Area[] | null> {
  try {
    return parseAreas(await env.HEARTBEAT.avalanche('areas'));
  } catch {
    return null;
  }
}
