import type { Env } from '../env';
import { errorFields, requestRecord } from '../observability';
import { clientKey } from '../rate-limit';
import { type ForecastSurface, reserveForecast } from './budget';
import { cachedForecast } from './cache';
import type { Forecast, ForecastInput } from './provider';

export class ForecastError extends Error {
  constructor(readonly status: 403 | 429 | 502 | 503 | 504) {
    super(status === 429 ? 'Forecast limit reached. Try again later.' : 'Forecast unavailable. Try again later.');
  }
}

export async function getForecast(
  env: Env,
  input: ForecastInput,
  request: Request,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  surface: ForecastSurface = 'mcp',
  mode: 'on-demand' | 'cache-only' = 'on-demand',
): Promise<Forecast> {
  if (env.FORECAST_ENABLED !== 'true') throw new ForecastError(503);
  const started = Date.now();
  let calls = 0;
  let rowsRead = 0;
  let rowsWritten = 0;
  let outcome = 'error';
  let stage = 'cache';
  let failure: { stage: string; error: string } | undefined;
  const record = requestRecord(request);
  try {
    const result = await cachedForecast(
      env,
      request,
      input,
      started,
      async (count) => {
        // Even a single missing or stale model would spend both forecast allowances.
        if (mode === 'cache-only') {
          outcome = 'crawler_blocked';
          throw new ForecastError(403);
        }
        stage = 'client_limit';
        const key = clientKey(request.headers.get('CF-Connecting-IP')) ?? 'unknown';
        // Count upstream calls, so a multi-model request pays for each model it fetches.
        if (!(await env.FORECAST_LIMIT.limit({ key, delta: count })).success) {
          outcome = 'client_limit';
          throw new ForecastError(429);
        }
        stage = 'budget';
        // Open-Meteo counts tenths above ten variables per model. Include the daily snowfall series.
        const cost = (count * Math.max(10, input.hourly.length + 1)) / 10;
        const production = env.FORECAST_BUDGET === 'production';
        const reservation = await reserveForecast(env.DB, Date.now(), cost, production, surface);
        rowsRead = reservation.rowsRead;
        rowsWritten = reservation.rowsWritten;
        record.readers.push({ rowsRead });
        if (!reservation.allowed) {
          outcome = 'budget_limit';
          throw new ForecastError(429);
        }
        calls = cost;
        stage = 'upstream';
      },
      async (single) => {
        const response = await env.HEARTBEAT.forecast(single);
        if ('status' in response) {
          throw new ForecastError(response.status);
        }
        return response;
      },
      ctx,
    );
    outcome = 'ok';
    return result;
  } catch (error) {
    if (calls && error instanceof ForecastError) outcome = 'upstream_' + error.status;
    if (error instanceof ForecastError) throw error;
    // Record only the name. Messages can contain request coordinates.
    failure = { stage, error: errorFields(error).name };
    throw new ForecastError(503);
  } finally {
    console.log(
      JSON.stringify({
        operation: 'forecast.request',
        surface,
        outcome,
        cache: record.cache ?? 'bypass',
        reservedCalls: calls,
        rowsRead,
        rowsWritten,
        durationMs: Date.now() - started,
        ...failure,
      }),
    );
  }
}
