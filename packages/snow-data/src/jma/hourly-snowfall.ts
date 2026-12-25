import type { JmaIssue } from './issues.ts';
import { HOUR, JST } from './source.ts';
import { knownWeatherCode } from './weather-codes.ts';

export interface HourlySnowfallReading {
  value: number | null;
  quality: number | null;
  state: 'observed' | 'missing' | 'not_observed';
}

export const amedas = 'https://www.jma.go.jp/bosai/amedas/';

export function hourlySnowfallSourceUrl(hour: number): string {
  if (!Number.isSafeInteger(hour) || hour % HOUR !== 0) throw new Error('AMeDAS map requires a whole observation hour');
  const stamp = new Date(hour + JST).toISOString().slice(0, 19).replace(/[-T:]/g, '');
  return `${amedas}data/map/${stamp}.json`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const weatherKeys = ['temp', 'windDirection', 'wind', 'humidity', 'sun1h', 'weather', 'visibility'] as const;
type Element = (typeof weatherKeys)[number] | 'snow1h';

function inRange(key: Element, value: number) {
  switch (key) {
    case 'snow1h':
      return Number.isSafeInteger(value) && value >= 0;
    case 'temp':
      return true;
    case 'windDirection':
      return Number.isInteger(value) && value >= 0 && value <= 16;
    case 'humidity':
      return value >= 0 && value <= 100;
    case 'sun1h':
      return value >= 0 && value <= 1;
    case 'weather':
      return knownWeatherCode(value);
    default:
      return value >= 0;
  }
}

function stationRow(raw: unknown, stationId: string, issues: JmaIssue[]) {
  if (isObject(raw)) return raw;
  if (raw !== undefined) issues.push({ stationId, element: 'row', reason: 'format', raw });
}

function readTuple(
  raw: unknown,
  stationId: string,
  element: Element,
  issues: JmaIssue[],
): [number | null, number | null] | undefined {
  if (
    !Array.isArray(raw) ||
    raw.length !== 2 ||
    (raw[0] !== null && !Number.isFinite(raw[0])) ||
    (raw[1] !== null && !Number.isSafeInteger(raw[1]))
  ) {
    issues.push({ stationId, element, reason: 'format', raw });
    return;
  }
  // Keep the source pair even outside the expected range, e.g. 102% humidity at Fujisan.
  const [value, quality] = raw;
  if (value !== null && !inRange(element, value)) issues.push({ stationId, element, reason: 'range', raw });
  if (quality !== null && (quality < 0 || quality > 7)) issues.push({ stationId, element, reason: 'quality', raw });
  return [value, quality];
}

function snowState(value: number | null, quality: number | null): HourlySnowfallReading['state'] {
  if (quality === null || quality === 7) return 'not_observed';
  if (value !== null && (quality === 0 || quality === 1 || quality === 4)) return 'observed';
  return 'missing';
}

export function readStationMap(bytes: ArrayBuffer): Record<string, unknown> {
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  if (!isObject(data)) throw new Error('Invalid AMeDAS station map');
  return data;
}

export function parseHourlySnowfall(
  bytes: ArrayBuffer,
  stations: ReadonlySet<string>,
  issues: JmaIssue[] = [],
): Map<string, HourlySnowfallReading> {
  return snowfallFromMap(readStationMap(bytes), stations, issues);
}

export function snowfallFromMap(data: Record<string, unknown>, stations: ReadonlySet<string>, issues: JmaIssue[] = []) {
  const readings = new Map<string, HourlySnowfallReading>();
  let foundSnowfall = false;
  for (const id of stations) {
    const row = stationRow(data[id], id, issues);
    const tuple = row && Object.hasOwn(row, 'snow1h') && readTuple(row.snow1h, id, 'snow1h', issues);
    if (!tuple) {
      readings.set(id, { value: null, quality: null, state: 'missing' });
      continue;
    }
    const [value, quality] = tuple;
    readings.set(id, { value, quality, state: snowState(value, quality) });
    foundSnowfall = true;
  }
  if (!foundSnowfall) throw new Error('No matching snow1h station in AMeDAS map');
  return readings;
}

export function weatherFromMap(data: Record<string, unknown>, stations: readonly string[], issues: JmaIssue[] = []) {
  const groups: Record<string, Record<string, (number | null)[]>> = {};
  let found = false;
  for (const id of stations) {
    const group = (groups[id.slice(0, 2)] ??= {});
    const row = stationRow(data[id], id, issues);
    if (!row) continue;
    const cells: (number | null)[] = [];
    let matched = false;
    for (const key of weatherKeys) {
      const tuple = Object.hasOwn(row, key) && readTuple(row[key], id, key, issues);
      if (!tuple) {
        cells.push(null, null);
        continue;
      }
      matched = true;
      cells.push(...tuple);
    }
    if (!matched) continue;
    while (cells.length && cells.at(-1) === null && cells.at(-2) === null) cells.length -= 2;
    group[id] = cells;
    found = true;
  }
  if (!found) throw new Error('No matching weather stations in AMeDAS map');
  return JSON.stringify(groups);
}
