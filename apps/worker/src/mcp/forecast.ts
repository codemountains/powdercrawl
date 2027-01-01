import type { McpServer } from '@modelcontextprotocol/server';
import { placeSources } from '@powdercrawl/snow-data/query';
import * as z from 'zod';
import type { Env } from '../env';
import { resolveForecast } from '../forecast/location';
import { hourly, limits, models } from '../forecast/provider';
import { ForecastError, getForecast } from '../forecast/service';
import { requestRecord } from '../observability';
import { forecastLicenseUrl, forecastUrl } from '../web/model';
import { cacheJsonSchema } from './schema-cache';
import { jstTime, language, placeCredits, placeId, snowPlace } from './schemas';

export const forecastTool = 'get_weather_forecast';
export const forecastSelection = z.strictObject({
  latitude: z.number().min(limits.latitude[0]).max(limits.latitude[1]),
  longitude: z.number().min(limits.longitude[0]).max(limits.longitude[1]),
  elevation: z
    .number()
    .min(limits.elevation[0])
    .max(limits.elevation[1])
    .optional()
    .describe('Elevation in metres for Open-Meteo. Omit for its terrain elevation.'),
  forecast_days: z.int().min(limits.forecast_days[0]).max(limits.forecast_days[1]),
  models: z.array(z.enum(models)).min(1).max(models.length),
  hourly: z
    .array(z.enum(hourly))
    .min(1)
    .max(hourly.length)
    .describe(
      'Explicitly select temperature_850hPa, temperature_700hPa or temperature_500hPa for forecasts aloft. Pressure levels vary in height.',
    ),
});
const inputSchema = cacheJsonSchema(
  forecastSelection.partial().extend({
    place_id: placeId.optional(),
    point: z.enum(['upper', 'base']).optional().describe('Ski resorts only. Defaults to upper.'),
    lang: language,
  }),
);
export const forecastOutput = z.object({
  request: forecastSelection,
  place: snowPlace
    .omit({ url: true })
    .optional()
    .describe('Selected point. A null elevation uses Open-Meteo terrain elevation.'),
  placeSources: placeCredits.optional(),
  source: z.url(),
  licenseUrl: z.url(),
  fetchedAt: jstTime.describe('Oldest retrieval across the selected models, in JST.'),
  url: z.url(),
  data: z.looseObject({
    modelMetadata: z
      .partialRecord(
        z.enum(models),
        z.object({
          fetchedAt: jstTime,
          latitude: z.number(),
          longitude: z.number(),
          elevation: z.number(),
        }),
      )
      .describe('Each requested model’s retrieval time and returned grid coordinates and elevation.'),
    latitude: z.number(),
    longitude: z.number(),
    elevation: z.number(),
    timezone: z.string(),
    utc_offset_seconds: z.number(),
    daily_units: z.record(z.string(), z.string()),
    daily: z
      .object({ time: z.array(z.iso.date()).describe('Calendar dates in JST for daily snowfall totals.') })
      .catchall(z.array(z.number().nullable()))
      .describe('Open-Meteo snowfall_sum in cm for each selected model, including negative values and nulls.'),
    hourly_units: z.record(z.string(), z.string()),
    hourly: z
      .object({
        time: z.array(z.string()).describe('Forecast times in JST as returned by Open-Meteo, without an offset.'),
      })
      .catchall(z.array(z.number().nullable())),
  }),
});
const outputSchema = cacheJsonSchema(forecastOutput);
export const forecastGuidance =
  'Unless the user selects specific models, omit models to compare all four. Show each model’s values at matching JST times and explain where the forecasts agree or differ. Present Open-Meteo model forecasts for the surrounding area. Warn that forecast errors can be large on summits and slopes. Never claim a pinpoint forecast or an official JMA forecast. Do not blend models, adjust values using observations or fill gaps.';

const description = [
  forecastGuidance,
  'Get hourly forecasts and daily snowfall around a search point in or near Japan. Pass either a place_id from get_nearby_snow (point only for a ski resort) or latitude and longitude with optional elevation. Flag estimated points. Coordinates and optional elevation go to Open-Meteo. The citation URL includes your location selection.',
  'Choose 1–7 days starting today JST (default 3). Omitting hourly returns all variables except pressure-level temperatures. Use data.hourly.time and data.hourly_units.',
  'Always use data.daily.snowfall_sum for daily totals, with data.daily.time (JST) and data.daily_units. Preserve negative values. Keep null unavailable. Multiple models use variable_model keys such as snowfall_sum_ecmwf_ifs.',
  'Cite each model with its forecast date or time, data.modelMetadata[model].fetchedAt, url, Open-Meteo source and CC BY 4.0 licenseUrl. Distinguish each model’s grid in data.modelMetadata from the requested point. The summary uses the first grid and oldest retrieval. For measured snow use observation tools.',
].join(' ');

export function registerForecast(
  server: McpServer,
  env: Env,
  origin: string,
  request: Request,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  notice: { type: 'text'; text: string },
) {
  server.registerTool(
    forecastTool,
    {
      title: 'Get hourly weather forecasts and daily snowfall totals',
      description,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ lang, ...args }) => {
      const start = Date.now();
      let outcome = 'error';
      try {
        const { input, place } = resolveForecast(args, lang ?? 'ja');
        const forecast = await getForecast(env, input, request, ctx);
        const result = {
          ...forecast,
          ...(place && { place, placeSources }),
          licenseUrl: forecastLicenseUrl,
          url: forecastUrl(origin, lang ?? 'ja', input, place),
        };
        outcome = 'ok';
        return {
          structuredContent: result,
          content: [{ type: 'text' as const, text: JSON.stringify(result) }, notice],
        };
      } catch (error) {
        const text =
          error instanceof RangeError || error instanceof ForecastError ? error.message : 'Forecast unavailable.';
        return { isError: true, content: [{ type: 'text' as const, text }] };
      } finally {
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [forecastTool],
            blobs: [outcome, requestRecord(request).cache ?? 'bypass'],
            doubles: [Date.now() - start],
          });
        } catch {}
      }
    },
  );
}
