import { HOUR, JST } from './source.ts';

export interface HourlySnowfallReading {
  value: number | null;
  quality: number | null;
  state: 'observed' | 'missing' | 'not_observed';
}

export function hourlySnowfallSourceUrl(hour: number): string {
  if (!Number.isSafeInteger(hour) || hour % HOUR !== 0) throw new Error('AMeDAS map requires a whole observation hour');
  const stamp = new Date(hour + JST).toISOString().slice(0, 19).replace(/[-T:]/g, '');
  return `https://www.jma.go.jp/bosai/amedas/data/map/${stamp}.json`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reading(tuple: unknown, station: string): HourlySnowfallReading {
  if (!Array.isArray(tuple) || tuple.length !== 2) throw new Error('Invalid AMeDAS snow1h tuple for ' + station);
  const [value, quality] = tuple;
  if (quality !== null && (!Number.isInteger(quality) || quality < 0 || quality > 7)) {
    throw new Error('Invalid AMeDAS snow1h quality for ' + station);
  }
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error('Invalid AMeDAS snow1h value for ' + station);
  }
  // The AMeDAS display uses the second tuple item to decide whether the first is a reading or a placeholder.
  if (quality === null || quality === 7) return { value: null, quality, state: 'not_observed' };
  if (value !== null && (quality === 0 || quality === 1 || quality === 4)) return { value, quality, state: 'observed' };
  return { value: null, quality, state: 'missing' };
}

export function readStationMap(bytes: ArrayBuffer): Record<string, unknown> {
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  if (!isObject(data)) throw new Error('Invalid AMeDAS station map');
  return data;
}

export function parseHourlySnowfall(
  bytes: ArrayBuffer,
  stations: ReadonlySet<string>,
): Map<string, HourlySnowfallReading> {
  return snowfallFromMap(readStationMap(bytes), stations);
}

export function snowfallFromMap(data: Record<string, unknown>, stations: ReadonlySet<string>) {
  const readings = new Map<string, HourlySnowfallReading>();
  let foundSnowfall = false;
  for (const id of stations) {
    const row = data[id];
    if (row === undefined || (isObject(row) && !Object.hasOwn(row, 'snow1h'))) {
      readings.set(id, { value: null, quality: null, state: 'missing' });
      continue;
    }
    if (!isObject(row)) throw new Error('Invalid AMeDAS station row for ' + id);
    readings.set(id, reading(row.snow1h, id));
    foundSnowfall = true;
  }
  if (!foundSnowfall) throw new Error('No matching snow1h station in AMeDAS map');
  return readings;
}

// Each station's cells pair a value with its AQC flag in this order. Only weather stations report
// present weather and visibility, and only some AMeDAS stations humidity and sunshine.
// Elements missing from the end of this list are left out of the station's cells.
export const weatherKeys = ['temp', 'windDirection', 'wind', 'humidity', 'sun1h', 'weather', 'visibility'] as const;

function validWeatherValue(key: (typeof weatherKeys)[number], value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  switch (key) {
    case 'temp':
      return true;
    case 'windDirection':
      return Number.isInteger(value) && value >= 0 && value <= 16;
    case 'humidity':
      return value >= 0 && value <= 100;
    // Sunshine during the past hour, in hours.
    case 'sun1h':
      return value >= 0 && value <= 1;
    case 'weather':
      return Number.isInteger(value) && value >= 0;
    default:
      return value >= 0;
  }
}

export function weatherFromMap(data: Record<string, unknown>, stations: readonly string[]) {
  const groups: Record<string, Record<string, (number | null)[]>> = {};
  let found = false;
  for (const id of stations) {
    const group = (groups[id.slice(0, 2)] ??= {});
    const row = data[id];
    if (row === undefined) continue;
    if (!isObject(row)) throw new Error('Invalid AMeDAS station row for ' + id);
    if (!weatherKeys.some((key) => Object.hasOwn(row, key))) continue;
    // Push each pair onto the cells of a station. The national map has over 1,000 stations, and
    // building a pair array per element only to flatten it costs measurable CPU on every collection.
    const cells: (number | null)[] = [];
    for (const key of weatherKeys) {
      if (!Object.hasOwn(row, key)) {
        cells.push(null, null);
        continue;
      }
      const tuple = row[key];
      if (!Array.isArray(tuple) || tuple.length !== 2) throw new Error('Invalid AMeDAS ' + key + ' tuple for ' + id);
      const [value, quality] = tuple;
      if (quality !== null && (!Number.isInteger(quality) || quality < 0 || quality > 7)) {
        throw new Error('Invalid AMeDAS ' + key + ' quality for ' + id);
      }
      if (value !== null && !validWeatherValue(key, value)) {
        throw new Error('Invalid AMeDAS ' + key + ' value for ' + id);
      }
      cells.push(value, quality);
    }
    while (cells.length && cells.at(-1) === null && cells.at(-2) === null) cells.length -= 2;
    group[id] = cells;
    found = true;
  }
  if (!found) throw new Error('No matching weather stations in AMeDAS map');
  return JSON.stringify(groups);
}
