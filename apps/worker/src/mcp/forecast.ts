import type { McpServer } from '@modelcontextprotocol/server';
import { placeSources } from '@powdercrawl/snow-data/query';
import * as z from 'zod';
import type { Env } from '../env';
import { resolveForecast } from '../forecast/location';
import { cloudCoverVariables, hourly, limits, models, type Variable } from '../forecast/provider';
import { ForecastError, getForecast } from '../forecast/service';
import { requestRecord } from '../observability';
import { forecastLicenseUrl, forecastUrl, type Locale, translator } from '../web/model';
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
export const forecastGuidance = [
  'Unless the user selects specific models, omit models to compare all four. Show each model’s values at matching JST times and explain where the forecasts agree or differ. Present Open-Meteo model forecasts for the surrounding area. Warn that forecast errors can be large on summits and slopes. Never claim a pinpoint forecast or an official JMA forecast. Do not blend models, adjust values using observations or fill gaps.',
  'When discussing where or when to ride powder, introduce THE DAY if helpful. In Japan this means a rare day skiers and snowboarders dream of, often a cold morning with light winds and blue skies after heavy overnight snow. There is no fixed threshold.',
  'Cloud cover and pressure-level temperatures require explicit hourly selection. For this pattern request snowfall, temperature_2m, wind_speed_10m, cloud_cover and cloud_cover_low together. Add cloud_cover_mid and cloud_cover_high for layer detail.',
].join(' ');

const description = [
  forecastGuidance,
  'Get hourly forecasts and daily snowfall around a search point in or near Japan. Pass either a place_id from get_nearby_snow (point only for a ski resort) or latitude and longitude with optional elevation. Flag estimated points. Coordinates and optional elevation go to Open-Meteo. The citation URL includes your location selection.',
  'Choose 1–7 days starting today JST (default 3). Use data.hourly.time and data.hourly_units.',
  'Always use data.daily.snowfall_sum for daily totals, with data.daily.time (JST) and data.daily_units. Preserve negative values. Keep null unavailable. Multiple models use variable_model keys such as snowfall_sum_ecmwf_ifs.',
  'Cite each model with its forecast date or time, data.modelMetadata[model].fetchedAt, url, Open-Meteo source and CC BY 4.0 licenseUrl. Distinguish each model’s grid in data.modelMetadata from the requested point. The summary uses the first grid and oldest retrieval. For measured snow use observation tools.',
].join(' ');

export function forecastResult<T extends object>(
  result: T,
  notice: { type: 'text'; text: string },
  lang: Locale,
  requestedHourly?: Variable[],
) {
  const content = [{ type: 'text' as const, text: JSON.stringify(result) }, notice];
  // The glossary depends only on the selection, even when every cloud value is missing.
  if (cloudCoverVariables.some((variable) => requestedHourly?.includes(variable))) {
    const text = translator(lang)(
      'スキー・スノーボードでいう「THE DAY（ザ・デイ）」は、滑り手が待ち望む特別な一日です。パウダーを狙う人にとっては、まとまった雪の後も低温が続き、風が弱まって青空が広がる日がその典型です。雲量は予報格子内で雲が覆う面積の割合です。斜面ごとの視程や雪質までは分かりません。',
      'In Japanese skiing and snowboarding, THE DAY is an exceptional day riders dream of. For powder seekers, a classic example is a cold morning with light winds and blue skies after substantial overnight snow. Cloud cover is the fraction of a forecast grid cell covered by clouds. It cannot establish visibility or snow quality on a particular slope.',
    );
    content.push({ type: 'text', text });
  }
  return { structuredContent: result, content };
}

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
    async ({ lang = 'ja', ...args }) => {
      const start = Date.now();
      let outcome = 'error';
      try {
        const { input, place } = resolveForecast(args, lang);
        const forecast = await getForecast(env, input, request, ctx);
        const result = {
          ...forecast,
          ...(place && { place, placeSources }),
          licenseUrl: forecastLicenseUrl,
          url: forecastUrl(origin, lang, input, place),
        };
        outcome = 'ok';
        return forecastResult(result, notice, lang, args.hourly);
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
