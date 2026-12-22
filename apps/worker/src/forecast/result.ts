import { type Forecast, type ForecastData, type ForecastInput, seriesKey } from './provider';

// Inputs follow the canonical request order. Only the keys change between single and multiple
// models. Preserve upstream arrays, including nulls and the original units, without recalculation.
export function combineForecasts(request: ForecastInput, entries: Omit<Forecast, 'request'>[]): Forecast {
  const first = entries[0];
  const modelMetadata: NonNullable<ForecastData['modelMetadata']> = {};
  const { latitude, longitude, elevation, timezone, utc_offset_seconds, timezone_abbreviation } = first.data;
  const time = first.data.hourly.time;
  const hourly = { time } as ForecastData['hourly'];
  const hourly_units: Record<string, string> = { time: first.data.hourly_units.time };
  let oldest = first.fetchedAt;
  for (const [i, model] of request.models.entries()) {
    const { data, fetchedAt } = entries[i];
    // A request can cross midnight JST between the KV lookup and the upstream calls.
    if (data.hourly.time.length !== time.length || !data.hourly.time.every((hour, j) => hour === time[j])) {
      throw new Error('Forecast hours do not match.');
    }
    if (fetchedAt < oldest) oldest = fetchedAt;
    modelMetadata[model] = { fetchedAt, latitude: data.latitude, longitude: data.longitude, elevation: data.elevation };
    for (const variable of request.hourly) {
      const key = seriesKey(request, model, variable);
      hourly[key] = data.hourly[variable];
      hourly_units[key] = data.hourly_units[variable];
    }
  }
  // The legacy summary uses the first model's grid and the oldest retrieval time. A combined
  // response has no single upstream generation time.
  const data =
    entries.length === 1
      ? { ...first.data, modelMetadata }
      : {
          latitude,
          longitude,
          elevation,
          timezone,
          utc_offset_seconds,
          ...(timezone_abbreviation && { timezone_abbreviation }),
          modelMetadata,
          hourly_units,
          hourly,
        };
  return { request, source: first.source, fetchedAt: oldest, data };
}
