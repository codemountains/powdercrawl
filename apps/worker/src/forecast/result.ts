import {
  dailyVariable,
  type Forecast,
  type ForecastData,
  type ForecastInput,
  type ModelForecast,
  seriesKey,
} from './provider';

export class MixedHoursError extends Error {
  override name = 'MixedHoursError';
}

/** Entries follow the order of the requested models. */
export function combineForecasts(request: ForecastInput, entries: ModelForecast[]): Forecast {
  const first = entries[0];
  const modelMetadata: ForecastData['modelMetadata'] = {};
  const { latitude, longitude, elevation, timezone, utc_offset_seconds, timezone_abbreviation } = first.data;
  const time = first.data.hourly.time;
  const hourly = { time } as ForecastData['hourly'];
  const hourly_units: Record<string, string> = { time: first.data.hourly_units.time };
  const daily = { time: first.data.daily.time } as ForecastData['daily'];
  const daily_units: Record<string, string> = { time: first.data.daily_units.time };
  let oldest = first.fetchedAt;
  for (const [i, model] of request.models.entries()) {
    const { data, fetchedAt } = entries[i];
    // A request can cross midnight JST between the KV lookup and the upstream calls.
    if (data.hourly.time.length !== time.length || !data.hourly.time.every((hour, j) => hour === time[j])) {
      throw new MixedHoursError('Forecast hours do not match.');
    }
    if (fetchedAt < oldest) oldest = fetchedAt;
    modelMetadata[model] = { fetchedAt, latitude: data.latitude, longitude: data.longitude, elevation: data.elevation };
    const dailyKey = seriesKey(request, model, dailyVariable);
    daily[dailyKey] = data.daily[dailyVariable];
    daily_units[dailyKey] = data.daily_units[dailyVariable];
    for (const variable of request.hourly) {
      const key = seriesKey(request, model, variable);
      hourly[key] = data.hourly[variable];
      hourly_units[key] = data.hourly_units[variable];
    }
  }
  // The summary uses the first model's grid and the oldest retrieval time. A combined response
  // has no single upstream generation time, so only one model keeps its extra upstream fields.
  const summary =
    entries.length === 1
      ? first.data
      : {
          latitude,
          longitude,
          elevation,
          timezone,
          utc_offset_seconds,
          ...(timezone_abbreviation && { timezone_abbreviation }),
        };
  return {
    request,
    source: first.source,
    fetchedAt: oldest,
    data: { ...summary, modelMetadata, hourly_units, hourly, daily_units, daily },
  };
}
