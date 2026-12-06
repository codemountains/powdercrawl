import type { SnowfallHours } from '../jma/snowfall-periods.ts';

export interface ObservationFilters {
  region?: string;
  hours?: SnowfallHours;
  minElevation?: number;
  maxElevation?: number;
  minSnowDepth?: number;
  maxSnowDepth?: number;
  minSnowfall?: number;
  maxSnowfall?: number;
  sort?: 'snowfall' | 'snow_depth';
  order?: 'asc' | 'desc';
  limit?: number;
}

export function within(value: number, min?: number, max?: number) {
  return Number.isFinite(value) && (min === undefined || value >= min) && (max === undefined || value <= max);
}

export function validateBounds(name: string, min?: number, max?: number, floor?: number) {
  if ((min !== undefined && !within(min, floor)) || (max !== undefined && !within(max, min ?? floor))) {
    throw new RangeError('Invalid ' + name + ' bounds');
  }
}

const radians = Math.PI / 180;
export function distanceKm(lat: number, lon: number, stationLat: number, stationLon: number) {
  const halfLat = ((lat - stationLat) * radians) / 2;
  const halfLon = ((lon - stationLon) * radians) / 2;
  const chord =
    Math.sin(halfLat) ** 2 + Math.cos(lat * radians) * Math.cos(stationLat * radians) * Math.sin(halfLon) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, chord)));
}

export function citationUrl(path: string, params: Record<string, number | string | undefined>) {
  const url = new URL(path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.href;
}
