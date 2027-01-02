import { DAY, HOUR, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { formatJstHour, jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { readBounded } from '../ingest/shared/fetch.ts';

export const models = ['jma_seamless', 'ecmwf_ifs', 'gfs_seamless', 'icon_seamless'] as const;
// Keep omitted selections compatible with clients that cached the previous request.hourly schema.
const defaultHourly = [
  'snowfall',
  'snow_depth',
  'precipitation',
  'rain',
  'temperature_2m',
  'wet_bulb_temperature_2m',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'freezing_level_height',
] as const;
export const pressureTemperatures = ['temperature_850hPa', 'temperature_700hPa', 'temperature_500hPa'] as const;
export const cloudCoverVariables = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'] as const;
export const hourly = [...defaultHourly, ...pressureTemperatures, ...cloudCoverVariables] as const;
export type Model = (typeof models)[number];
export type Variable = (typeof hourly)[number];
export const dailyVariable = 'snowfall_sum';
type SeriesKey<T extends string> = T | `${T}_${Model}`;
type Series<T extends string> = { time: string[] } & Record<T, (number | null)[]>;

// A bounding box around Japan, including the outlying islands.
export const limits = {
  latitude: [20, 46],
  longitude: [122, 154],
  elevation: [-100, 4000],
  forecast_days: [1, 7],
} as const;

export type ForecastInput = {
  latitude: number;
  longitude: number;
  elevation?: number;
  forecast_days: number;
  models: Model[];
  hourly: Variable[];
};

/** Each upstream request covers one model, so models can be cached and refreshed separately. */
export type ModelInput = ForecastInput & { models: [Model] };

export type ModelMetadata = {
  fetchedAt: string;
  latitude: number;
  longitude: number;
  elevation: number;
};

type Grid = {
  latitude: number;
  longitude: number;
  elevation: number;
  timezone: string;
  utc_offset_seconds: number;
  timezone_abbreviation?: string;
  hourly_units: Record<string, string>;
  daily_units: Record<string, string>;
};

/** One model's response from Open-Meteo. */
export type ModelData = Grid & {
  hourly: Series<Variable>;
  daily: Series<typeof dailyVariable>;
};

export type ModelForecast = {
  fetchedAt: string;
  source: string;
  data: ModelData;
};

export type ForecastData = Grid & {
  modelMetadata: Partial<Record<Model, ModelMetadata>>;
  hourly: Series<SeriesKey<Variable>>;
  daily: Series<SeriesKey<typeof dailyVariable>>;
};

export type Forecast = {
  request: ForecastInput;
  fetchedAt: string;
  source: string;
  data: ForecastData;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function within(field: keyof typeof limits, value: unknown): number {
  const [min, max] = limits[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`Use a number between ${min} and ${max} for ${field}.`);
  }
  return value;
}

function selection<T extends string>(field: string, value: unknown, allowed: readonly T[]): T[] {
  if (value === undefined) return [...allowed];
  if (Array.isArray(value) && value.length > 0 && value.length <= allowed.length) {
    const selected = allowed.filter((key) => value.includes(key));
    if (selected.length === value.length) return selected;
  }
  throw new RangeError(`Choose distinct supported values for ${field}.`);
}

/** Keep a stable parameter order for requests and cache keys. Preserve the exact coordinates. */
export function parseInput(input: unknown): ForecastInput {
  if (
    !record(input) ||
    Object.keys(input).some((key) => !Object.hasOwn(limits, key) && key !== 'hourly' && key !== 'models')
  ) {
    throw new RangeError('Invalid forecast parameters.');
  }
  const days = within('forecast_days', input.forecast_days === undefined ? 3 : input.forecast_days);
  if (!Number.isInteger(days)) throw new RangeError('Use whole days for forecast_days.');
  return {
    latitude: within('latitude', input.latitude),
    longitude: within('longitude', input.longitude),
    ...(input.elevation === undefined ? {} : { elevation: within('elevation', input.elevation) }),
    forecast_days: days,
    models: selection('models', input.models, models),
    hourly: input.hourly === undefined ? [...defaultHourly] : selection('hourly', input.hourly, hourly),
  };
}

/** Follow Open-Meteo's naming, which omits model suffixes when a request specifies just one model. */
export function seriesKey<T extends Variable | typeof dailyVariable>(
  input: ForecastInput,
  model: Model,
  variable: T,
): SeriesKey<T> {
  return input.models.length === 1 ? variable : `${variable}_${model}`;
}

const units: Record<Variable, string> = {
  snowfall: 'cm',
  snow_depth: 'm',
  precipitation: 'mm',
  rain: 'mm',
  temperature_2m: '°C',
  wet_bulb_temperature_2m: '°C',
  wind_speed_10m: 'm/s',
  wind_direction_10m: '°',
  wind_gusts_10m: 'm/s',
  freezing_level_height: 'm',
  temperature_850hPa: '°C',
  temperature_700hPa: '°C',
  temperature_500hPa: '°C',
  cloud_cover: '%',
  cloud_cover_low: '%',
  cloud_cover_mid: '%',
  cloud_cover_high: '%',
};

function validValues(values: unknown, length: number): values is (number | null)[] {
  return Array.isArray(values) && values.length === length && values.every((v) => v === null || Number.isFinite(v));
}

export function validData(data: unknown, input: ModelInput, now: number): data is ModelData {
  if (
    !record(data) ||
    typeof data.latitude !== 'number' ||
    Math.abs(data.latitude) > 90 ||
    typeof data.longitude !== 'number' ||
    Math.abs(data.longitude) > 180 ||
    !Number.isFinite(data.elevation) ||
    data.timezone !== 'Asia/Tokyo' ||
    data.utc_offset_seconds !== 32400
  ) {
    return false;
  }
  const { hourly: rows, hourly_units: labels } = data;
  const keys = 1 + input.hourly.length;
  if (
    !record(rows) ||
    !record(labels) ||
    labels.time !== 'iso8601' ||
    Object.keys(rows).length !== keys ||
    Object.keys(labels).length !== keys
  ) {
    return false;
  }
  const start = jstDayStart(now);
  const hours = input.forecast_days * 24;
  if (
    !Array.isArray(rows.time) ||
    rows.time.length !== hours ||
    !rows.time.every((time, i) => time === formatJstHour(start + i * HOUR))
  ) {
    return false;
  }
  const { daily, daily_units } = data;
  if (
    !record(daily) ||
    !record(daily_units) ||
    Object.keys(daily).length !== 2 ||
    Object.keys(daily_units).length !== 2 ||
    daily_units.time !== 'iso8601' ||
    daily_units[dailyVariable] !== 'cm' ||
    !Array.isArray(daily.time) ||
    daily.time.length !== input.forecast_days ||
    !daily.time.every((date, i) => date === formatJstHour(start + i * DAY).slice(0, 10)) ||
    !validValues(daily[dailyVariable], input.forecast_days)
  ) {
    return false;
  }
  for (const variable of input.hourly) {
    const values = rows[variable];
    if (!validValues(values, hours)) return false;
    // Unsupported fields can have the literal unit "undefined" and a complete series of nulls.
    const unit = labels[variable];
    if (unit !== units[variable] && !(unit === 'undefined' && values.every((v) => v === null))) return false;
  }
  return true;
}

export class UpstreamError extends Error {
  readonly status?: number;

  constructor(status?: number) {
    super('Open-Meteo forecast unavailable.');
    this.status = status;
  }
}

export async function fetchForecast(input: ModelInput, fetcher: typeof fetch, now: number): Promise<ModelForecast> {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  for (const [name, value] of Object.entries(input)) {
    url.searchParams.set(name, String(value));
  }
  url.searchParams.set('daily', dailyVariable);
  url.searchParams.set('timezone', 'Asia/Tokyo');
  url.searchParams.set('wind_speed_unit', 'ms');

  try {
    const response = await fetcher(url, { redirect: 'manual' });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new UpstreamError(response.status);
    }
    const bytes = await readBounded(response.body, 512 * 1024, 'Oversized forecast.');
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!validData(data, input, now)) throw new UpstreamError();
    return { fetchedAt: jstTimestamp(now), source: 'https://open-meteo.com/', data };
  } catch (error) {
    // Transport and parsing errors can contain request coordinates or upstream payloads.
    throw error instanceof UpstreamError ? error : new UpstreamError();
  }
}
