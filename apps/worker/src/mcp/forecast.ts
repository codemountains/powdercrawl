import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Env } from '../env';
import { hourly, limits, models, parseInput } from '../forecast/provider';
import { ForecastError, getForecast } from '../forecast/service';
import { requestRecord } from '../observability';
import { forecastUrl } from '../web/model';
import { cacheJsonSchema } from './schema-cache';
import { jstTime, language } from './schemas';

export const forecastTool = 'get_weather_forecast';
const selection = z.strictObject({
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
  hourly: z.array(z.enum(hourly)).min(1).max(hourly.length),
});
const inputSchema = cacheJsonSchema(
  selection.partial({ models: true, hourly: true, forecast_days: true }).extend({ lang: language }),
);
const outputSchema = cacheJsonSchema(
  z.object({
    request: selection,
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
      hourly_units: z.record(z.string(), z.string()),
      hourly: z
        .object({
          time: z.array(z.string()).describe('Forecast times in JST as returned by Open-Meteo, without an offset.'),
        })
        .catchall(z.array(z.number().nullable())),
    }),
  }),
);
const description = [
  'Get Open-Meteo hourly forecasts for one location in or near Japan. The requested coordinates and optional elevation go to Open-Meteo and appear in the citation URL. Use destination coordinates only.',
  'Choose one to seven calendar days from midnight today JST (default three). Request only needed hourly fields and models. Omit either selection for all supported values.',
  'Read data.hourly.time in JST and use data.hourly_units. Keys are variable_model for multiple models and variable for one. Keep null unavailable. Cite each model separately with its forecast time, retrieval time from data.modelMetadata[model].fetchedAt, url, Open-Meteo source and CC BY 4.0 licenseUrl.',
  'Use data.modelMetadata[model] for each returned grid and distinguish it from the requested point. The grid in data is for request.models[0]. Top-level fetchedAt is the oldest retrieval. Model output can differ greatly from summit or slope conditions. For measured snow use observation tools.',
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
      title: 'Get hourly weather forecasts',
      description,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ lang, ...args }) => {
      const start = Date.now();
      let outcome = 'error';
      try {
        const input = parseInput(args);
        const forecast = await getForecast(env, input, request, ctx);
        const result = {
          ...forecast,
          licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          url: forecastUrl(origin, lang ?? 'ja', input),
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
