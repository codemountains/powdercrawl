import { defaultSnowfallHours, snowfallHours } from '@powdercrawl/snow-data/query';

// Query parameter parsers for data pages. Invalid input throws a RangeError, which the app serves as 400.

/** A positive whole number up to max, or the default when absent. */
export function integerParam(params: URLSearchParams, name: string, defaultValue: number, max: number) {
  const input = params.get(name);
  if (input === null) return defaultValue;
  const value = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError(name);
  return value;
}

/** Any finite decimal number, or undefined when absent. The query layer checks its range. */
export function numericParam(params: URLSearchParams, key: string) {
  const raw = params.get(key);
  if (raw === null) return undefined;
  const value = Number(raw);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value)) throw new RangeError(key);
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
