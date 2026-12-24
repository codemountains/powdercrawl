import { type Place, resolvePlace } from '@powdercrawl/snow-data/query';
import type { Locale } from '../web/model';
import { type ForecastInput, parseInput } from './provider';

type Selection = { forecast_days?: number; models?: string[]; hourly?: string[] };

export function forecastAtPlace(place: Place, options: Selection): ForecastInput {
  return parseInput({
    latitude: place.latitude,
    longitude: place.longitude,
    elevation: place.elevation ?? undefined,
    forecast_days: options.forecast_days,
    models: options.models,
    hourly: options.hourly,
  });
}

type Location = Partial<Pick<ForecastInput, 'latitude' | 'longitude' | 'elevation'>> & {
  place_id?: string;
  point?: string;
};

/** Keep place metadata out of both the provider request and the forecast cache key. */
export function resolveForecast(
  { place_id, point, ...args }: Location & Selection,
  lang: Locale,
): { input: ForecastInput; place?: Place } {
  if (place_id === undefined) {
    if (point !== undefined) throw new RangeError('Use point only with a ski resort ID.');
    if (args.latitude === undefined || args.longitude === undefined)
      throw new RangeError('Pass either place_id or both latitude and longitude.');
    return { input: parseInput(args) };
  }
  if (args.latitude !== undefined || args.longitude !== undefined || args.elevation !== undefined)
    throw new RangeError('Use place_id without latitude, longitude or elevation.');
  const place = resolvePlace(place_id, lang, point);
  return { input: forecastAtPlace(place, args), place };
}
