import { defaultSnowfallHours, snowfallHours } from '@powdercrawl/snow-data/query';

// Query parameter parsers for data pages. Invalid input throws a RangeError, which the app serves as 400.

/** A positive whole number up to max, written in digits only, or undefined. */
function count(input: string, max: number) {
  const value = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(value) && value >= 1 && value <= max ? value : undefined;
}

/** A finite decimal number, or undefined. */
function decimal(input: string) {
  const value = Number(input);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) && Number.isFinite(value) ? value : undefined;
}

/** A positive whole number up to max, or the default when absent. */
export function integerParam(params: URLSearchParams, name: string, defaultValue: number, max: number) {
  const input = params.get(name);
  if (input === null) return defaultValue;
  const value = count(input, max);
  if (value === undefined) throw new RangeError(name);
  return value;
}

/** Any finite decimal number, or undefined when absent. The query layer checks its range. */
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

// Canonical spellings, for the one URL of a cached page. Each returns null for a value the page rejects.

/** The digits, without leading zeros, of a value that integerParam accepts. */
export function integerSpelling(max: number) {
  return (input: string) => {
    const value = count(input, max);
    return value === undefined ? null : String(value);
  };
}

/** The digits of a numericParam value that the query layer accepts as a whole number from 1 to max. */
export function wholeNumberSpelling(max: number) {
  return (input: string) => {
    const value = decimal(input);
    return value !== undefined && Number.isSafeInteger(value) && value >= 1 && value <= max ? String(value) : null;
  };
}
