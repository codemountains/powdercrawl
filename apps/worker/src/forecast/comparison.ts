import { jstDayStart } from '@powdercrawl/snow-data/jma/source';
import type { Place } from '@powdercrawl/snow-data/query';
import { formatJstHour } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../env';
import { requestRecord } from '../observability';
import { forecastLicenseUrl, forecastUrl, type Locale } from '../web/model';
import { forecastAtPlace } from './location';
import type { Forecast, ForecastInput } from './provider';
import { ForecastError, getForecast } from './service';

type Options = Partial<Pick<ForecastInput, 'models' | 'hourly' | 'forecast_days'>>;
type Failure = { status: 'rate_limited' | 'skipped' | 'unavailable' | 'date_changed' };
type Result = Failure | (Forecast & { status: 'ok'; url: string; licenseUrl: string });

// One day of one variable from one model at one place contributes 24 hourly values.
export const maxComparisonSeriesDays = 120;

/** Preserve place order. A shared observation station does not imply a shared forecast. */
export async function comparisonForecasts(
  env: Env,
  places: Place[],
  options: Options,
  request: Request,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  origin: string,
  lang: Locale,
  now = Date.now(),
): Promise<Result[]> {
  // Validate the entire comparison before spending the first reservation.
  const inputs = places.map((place) =>
    forecastAtPlace(place, {
      forecast_days: options.forecast_days ?? 2,
      models: options.models ?? ['jma_seamless', 'ecmwf_ifs'],
      hourly: options.hourly ?? ['snowfall', 'temperature_2m', 'wind_speed_10m'],
    }),
  );
  const { models, hourly, forecast_days } = inputs[0];
  if (inputs.length * models.length * hourly.length * forecast_days > maxComparisonSeriesDays) {
    throw new RangeError(
      `Choose fewer places, models, hourly variables or days. Their product must not exceed ${maxComparisonSeriesDays}.`,
    );
  }
  const start = jstDayStart(now);
  const firstHour = formatJstHour(start);
  const byInput = new Map<string, Forecast | Failure>();
  let limited = false;
  // Models load concurrently inside getForecast. Visit locations in sequence so a
  // quota refusal stops further calls without discarding earlier results.
  async function load(input: ForecastInput): Promise<Forecast | Failure> {
    if (limited || request.signal.aborted) return { status: 'skipped' };
    if (jstDayStart(Date.now()) !== start) return { status: 'date_changed' };
    try {
      const result = await getForecast(env, input, request, ctx);
      // The provider can cross midnight between the cache lookup and retrieval.
      return result.data.hourly.time[0] === firstHour ? result : { status: 'date_changed' };
    } catch (error) {
      if (!(error instanceof ForecastError)) throw error;
      limited = error.status === 429;
      return { status: limited ? 'rate_limited' : 'unavailable' };
    }
  }

  const results: Result[] = [];
  const record = requestRecord(request);
  let missed = false;
  for (const [index, input] of inputs.entries()) {
    const key = JSON.stringify(input);
    const result = byInput.get(key) ?? (await load(input));
    byInput.set(key, result);
    missed ||= record.cache === 'miss';
    results.push(
      'status' in result
        ? result
        : {
            ...result,
            status: 'ok',
            url: forecastUrl(origin, lang, input, places[index]),
            licenseUrl: forecastLicenseUrl,
          },
    );
  }
  // Preserve per-place logs, but only count a complete cache hit at request level.
  if (missed) record.cache = 'miss';
  return results;
}
