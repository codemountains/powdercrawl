import type { Env } from '../env';
import { requestRecord } from '../observability';
import { clientKey } from '../rate-limit';
import { reserveForecast } from './budget';
import { cachedForecast } from './cache';
import type { Forecast, ForecastInput } from './provider';

export class ForecastError extends Error {
  constructor(readonly status: 429 | 502 | 503 | 504) {
    super(status === 429 ? 'Forecast limit reached. Try again later.' : 'Forecast unavailable. Try again later.');
  }
}

export async function getForecast(env: Env, input: ForecastInput, request: Request): Promise<Forecast> {
  if (env.FORECAST_ENABLED !== 'true') throw new ForecastError(503);
  const started = Date.now();
  let calls = 0;
  let rowsRead = 0;
  let rowsWritten = 0;
  let outcome = 'error';
  const record = requestRecord(request);
  try {
    const result = await cachedForecast(
      env,
      request,
      input,
      started,
      async (count) => {
        const key = clientKey(request.headers.get('CF-Connecting-IP')) ?? 'unknown';
        if (!(await env.FORECAST_LIMIT.limit({ key })).success) {
          outcome = 'client_limit';
          throw new ForecastError(429);
        }
        // One point, at most ten variables and seven days. Reserve a full call per model even for subsets.
        const reservation = await reserveForecast(env.DB, Date.now(), count, env.FORECAST_BUDGET === 'production');
        rowsRead = reservation.rowsRead;
        rowsWritten = reservation.rowsWritten;
        record.readers.push({ rowsRead });
        if (!reservation.allowed) {
          outcome = 'budget_limit';
          throw new ForecastError(429);
        }
        calls = count;
      },
      async (single) => {
        // The private service has tracing off. Its outbound forecast URL contains precise coordinates.
        const response = await env.HEARTBEAT.forecast(single);
        if ('status' in response) {
          throw new ForecastError(response.status);
        }
        return response;
      },
    );
    outcome = 'ok';
    return result;
  } catch (error) {
    if (calls && error instanceof ForecastError) outcome = 'upstream_' + error.status;
    throw error instanceof ForecastError ? error : new ForecastError(503);
  } finally {
    console.log(
      JSON.stringify({
        operation: 'forecast.request',
        outcome,
        cache: record.cache ?? 'bypass',
        reservedCalls: calls,
        rowsRead,
        rowsWritten,
        durationMs: Date.now() - started,
      }),
    );
  }
}
