import type { ForecastData, ForecastInput, Variable } from '../../apps/worker/src/forecast/provider.ts';

// Synthetic Open-Meteo response for a point near Hakuba. Generate the wire keys independently of the provider.
export function forecastFixture(input: ForecastInput, now: number): Omit<ForecastData, 'modelMetadata'> {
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
  const today = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
  const time = Array.from({ length: input.forecast_days * 24 }, (_, i) =>
    new Date(Date.parse(today) + i * 3600_000).toISOString().slice(0, 16),
  );
  const hourly = { time } as ForecastData['hourly'];
  const hourly_units: Record<string, string> = { time: 'iso8601' };
  const dates = time.filter((_, i) => i % 24 === 0).map((hour) => hour.slice(0, 10));
  const daily = { time: dates } as ForecastData['daily'];
  const daily_units: Record<string, string> = { time: 'iso8601' };
  const firstDay = { jma_seamless: -0.02, ecmwf_ifs: 0, gfs_seamless: null, icon_seamless: 3.89 };
  for (const model of input.models) {
    const dailyKey = input.models.length === 1 ? 'snowfall_sum' : (`snowfall_sum_${model}` as const);
    daily_units[dailyKey] = 'cm';
    daily[dailyKey] = dates.map((_, i) => (i === 0 ? firstDay[model] : i + 0.23));
    for (const variable of input.hourly) {
      const key = input.models.length === 1 ? variable : (`${variable}_${model}` as const);
      const missing =
        (model === 'jma_seamless' && ['snow_depth', 'wind_gusts_10m', 'freezing_level_height'].includes(variable)) ||
        (model === 'ecmwf_ifs' && (variable === 'freezing_level_height' || variable.endsWith('hPa')));
      hourly_units[key] = missing ? 'undefined' : units[variable];
      hourly[key] = variable.startsWith('cloud_cover')
        ? time.map((_, i) => (i === 0 ? null : i === 1 ? 0 : 100))
        : time.map((_, i) => (missing || i === 1 ? null : i === 0 ? 0 : 1.2));
    }
  }
  return {
    latitude: 36.65,
    longitude: 137.75,
    elevation: input.elevation ?? 728,
    utc_offset_seconds: 32400,
    timezone: 'Asia/Tokyo',
    daily_units,
    daily,
    hourly_units,
    hourly,
  };
}
