import { defaultSnowfallHours, maxCompareStations, snowfallHours } from '@powdercrawl/snow-data/query';
import { formatJstHour, parseJstHour } from '@powdercrawl/snow-data/query/hourly-time';
import { areaByName } from '@powdercrawl/snow-data/stations/regions';

function count(input: string, max: number) {
  const value = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(value) && value >= 1 && value <= max ? value : undefined;
}

function decimal(input: string) {
  const value = Number(input);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) && Number.isFinite(value) ? value : undefined;
}

export function integerParam(params: URLSearchParams, name: string, defaultValue: number, max: number) {
  const input = params.get(name);
  if (input === null) return defaultValue;
  const value = count(input, max);
  if (value === undefined) throw new RangeError(name);
  return value;
}

export function numericParam(params: URLSearchParams, key: string) {
  const raw = params.get(key);
  if (raw === null) return undefined;
  const value = decimal(raw);
  if (value === undefined) throw new RangeError(key);
  return value;
}

export function snowfallPeriodParam(params: URLSearchParams) {
  const raw = numericParam(params, 'period_hours') ?? defaultSnowfallHours;
  const hours = snowfallHours.find((hours) => hours === raw);
  if (!hours) throw new RangeError('period_hours');
  return hours;
}

export function elementParam(params: URLSearchParams) {
  const value = params.get('element');
  if (value === null) return undefined;
  if (value === 'snow_depth' || value === 'precipitation' || value === 'temperature' || value === 'wind') return value;
  throw new RangeError('element');
}

export function integerSpelling(max: number) {
  return (input: string) => {
    const value = count(input, max);
    return value === undefined ? null : String(value);
  };
}

/** A returned time such as 2026-12-18T21:00:00+09:00 redirects to its cited spelling, 2026-12-18T21:00. */
export function jstHourSpelling(input: string) {
  try {
    return formatJstHour(parseJstHour(input));
  } catch {
    return null;
  }
}

export function stationIdsSpelling(input: string) {
  const ids = input.split(',');
  const valid = ids.length <= maxCompareStations && new Set(ids).size === ids.length;
  return valid && ids.every((id) => /^\d{5}$/.test(id)) ? input : null;
}

/** Only an area slug is cached. Other spellings resolve to the same area without a cached copy. */
export function areaSlugSpelling(input: string) {
  return areaByName(input)?.id === input ? input : null;
}

export function wholeNumberSpelling(max: number) {
  return (input: string) => {
    const value = decimal(input);
    return value !== undefined && Number.isSafeInteger(value) && value >= 1 && value <= max ? String(value) : null;
  };
}
