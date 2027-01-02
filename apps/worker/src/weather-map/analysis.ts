import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { readBounded } from '../ingest/shared/fetch';
import { weatherMapApi } from '../web/model';
import { compactHour, utcHour } from './schema';

const directory = 'https://www.jma.go.jp/bosai/jmatile/data/snow/';
export const analysisSource = 'https://www.jma.go.jp/bosai/snow/';

function jmaFetch(file: string) {
  // Build a new request, without forwarding visitor headers or the map's search coordinates.
  return fetch(directory + file, {
    headers: { 'CF-Connecting-IP': '0.0.0.0', 'X-Forwarded-For': '0.0.0.0', 'X-Real-IP': '0.0.0.0' },
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
}

export function parseAnalysis(rows: unknown, now: number) {
  const hours = new Set<string>();
  if (!Array.isArray(rows)) return [];
  for (const row of rows) {
    // The same list contains forecasts, including forecasts for the same valid hour.
    const { basetime, validtime, elements } = row ?? {};
    if (typeof validtime !== 'string' || basetime !== validtime || !/^\d{10}0000$/.test(validtime)) continue;
    if (!Array.isArray(elements) || !elements.includes('snowf03h')) continue;
    const time = validtime.replace(/^(....)(..)(..)(..)0000$/, '$1-$2-$3T$4:00:00Z');
    if (utcHour.safeParse(time).success && Date.parse(time) <= now) hours.add(time);
  }
  const ordered = [...hours].sort();
  const last = Date.parse(ordered.at(-1) ?? '');
  if (last < now - 24 * HOUR) return [];
  return ordered.filter((time) => Date.parse(time) >= last - 24 * HOUR);
}

// Every analysis tile reuses the same short-lived list of published hours.
export async function analysisIndex(origin: string, waitUntil: ExecutionContext['waitUntil'], cacheOnly = false) {
  const cache = typeof caches === 'undefined' ? undefined : caches.default;
  const key = new Request(origin + weatherMapApi + '/_analysis-index');
  const cached = await cache?.match(key);
  if (cached) return cached.json<{ analysis: string[]; retrievedAt: string }>();
  if (cacheOnly) return;
  const response = await jmaFetch('targetTimes.json');
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return;
  }
  const bytes = await readBounded(response.body, 256 * 1024, 'Oversized snow analysis index');
  const analysis = parseAnalysis(JSON.parse(new TextDecoder().decode(bytes)), Date.now());
  if (!analysis.length) return;
  const result = { analysis, retrievedAt: new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z') };
  if (cache) waitUntil(cache.put(key, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=180' } })));
  return result;
}

const tile = /^snow\/(\d{10})\/(?:(4|6|8|10)\/(0|[1-9]\d{0,3})\/(0|[1-9]\d{0,3})\.png|mask\.geojson)$/;

// Reject invalid tiles before making any external request. The JMA grid only covers Japan.
export function analysisTile(path: string) {
  const match = tile.exec(path);
  if (!match) return;
  const [, hour, zoom, column, row] = match;
  const time = hour + '0000';
  const base = time + '/none/' + time + '/surf/';
  if (!zoom) return { hour, mask: true, file: base + 'snowf03h_nd/data.geojson' };
  const size = 2 ** Number(zoom);
  const x = (longitude: number) => Math.floor(((longitude + 180) / 360) * size);
  const y = (latitude: number) =>
    Math.floor(((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) * size) / 2);
  if (Number(column) < x(122) || Number(column) > x(154) || Number(row) < y(46) || Number(row) > y(20)) return;
  return { hour, mask: false, file: base + 'snowf03h/' + zoom + '/' + column + '/' + row + '.png' };
}

export async function snowTile(path: string, origin: string, waitUntil: ExecutionContext['waitUntil']) {
  const target = analysisTile(path);
  if (!target) return;
  const index = await analysisIndex(origin, waitUntil);
  if (!index) throw new Error('Analysis unavailable');
  if (!index.analysis.some((time) => compactHour(time) === target.hour)) return;
  const response = await jmaFetch(target.file);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    if (!target.mask && response.status === 404) {
      // The JMA raster is sparse. Leave an empty tile transparent instead of reporting a zero.
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'public, max-age=300' } });
    }
    throw new Error('Analysis unavailable');
  }
  const bytes = await readBounded(response.body, 2 * 1024 * 1024, 'Oversized snow analysis tile');
  if (target.mask) {
    const mask = JSON.parse(new TextDecoder().decode(bytes));
    if (mask?.type !== 'FeatureCollection' || !Array.isArray(mask.features)) throw new Error('Invalid analysis mask');
  } else if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => value === bytes[i])) {
    throw new Error('Invalid analysis tile');
  }
  return new Response(bytes, {
    headers: {
      'Content-Type': target.mask ? 'application/geo+json' : 'image/png',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
