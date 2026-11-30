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

export function parseHourlySnowfall(bytes: ArrayBuffer, stations: ReadonlySet<string>): Map<string, HourlySnowfallReading> {
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  if (!isObject(data)) throw new Error('Invalid AMeDAS station map');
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
