import type { McpServer } from '@modelcontextprotocol/server';
import {
  defaultNearbyRadiusKm,
  defaultSnowfallHours,
  maxComparePlaces,
  maxNearbyRadiusKm,
  minComparePlaces,
  resolvePlace,
  SnowData,
} from '@powdercrawl/snow-data/query';
import * as z from 'zod';
import type { Env } from '../env';
import { comparisonForecasts, maxComparisonSeriesDays } from '../forecast/comparison';
import { logError, requestRecord, type TracingContext } from '../observability';
import { forecastGuidance, forecastOutput, forecastSelection } from './forecast';
import { cacheJsonSchema } from './schema-cache';
import {
  jstHour,
  language,
  placeCredits,
  placeId,
  snowfallPeriod,
  snowfallRow,
  snowPlace,
  stationId,
  time,
} from './schemas';
import { snowfallTotalsSchema } from './tools';

export const comparePlacesTool = 'compare_places';
const destination = z.strictObject({
  place_id: placeId,
  point: z.enum(['upper', 'base']).optional().describe('Ski resorts only. Defaults to upper. Omit for mountains.'),
});
const inputSchema = cacheJsonSchema(
  forecastSelection
    .pick({ forecast_days: true, models: true, hourly: true })
    .partial()
    .extend({
      places: z.array(destination).min(minComparePlaces).max(maxComparePlaces),
      period_hours: snowfallPeriod.default(defaultSnowfallHours),
      radius_km: z.number().positive().max(maxNearbyRadiusKm).default(defaultNearbyRadiusKm),
      from_jst: jstHour
        .optional()
        .describe('Also total hourly snowfall after this JST hour, as in get_snowfall_totals.'),
      to_jst: jstHour.optional().describe('End hour for totals, inclusive. Omit to use the latest published hour.'),
      include_forecast: z.boolean().default(true).describe('Set false for observations alone.'),
      lang: language,
    }),
);
const forecast = z.union([
  forecastOutput.omit({ place: true, placeSources: true }).extend({ status: z.literal('ok') }),
  z.object({ status: z.enum(['unavailable', 'rate_limited', 'skipped', 'date_changed']) }),
]);
const outputSchema = cacheJsonSchema(
  z.object({
    places: z.array(
      snowPlace.extend({
        stationId: stationId.nullable().describe('Join to rows and totals.rows by station.id. Null if none in range.'),
        distanceKm: z.number().nonnegative().nullable(),
        forecast: forecast.optional(),
      }),
    ),
    radiusKm: z.number(),
    hours: snowfallPeriod,
    observedAt: time,
    rows: z.array(snowfallRow),
    totals: snowfallTotalsSchema.nullable(),
    totalsError: z.string().nullable(),
    source: z.url(),
    placeSources: placeCredits,
  }),
);

const description = [
  `Compare ${minComparePlaces}–${maxComparePlaces} mountain and ski resort points in Japan. Resolve names with get_nearby_snow first. You can compare upper and base at the same resort.`,
  'Each place links to its nearest snow station, if any. Report distance, elevation, estimated points, common observedAt, quality and URLs. Shared station readings are not slope or summit measurements.',
  'Use rows for rolling snowfall and snow depth. For overnight snowfall also pass from_jst and optionally to_jst as in get_snowfall_totals. Cite totals.start, end, coverage and url. Never replace gaps with zero.',
  `Forecasts default to 2 days, JMA Seamless and ECMWF IFS, hourly snowfall, temperature and wind speed. Places × models × hourly variables × days must be at most ${maxComparisonSeriesDays}.`,
  forecastGuidance,
  'Compare matching JST times per model. Cite each forecast URL, modelMetadata grid, elevation and retrieval time, Open-Meteo and licenseUrl. Use daily snowfall_sum as supplied. Report non-ok status, never substitute a forecast.',
].join(' ');

export function registerComparePlaces(
  server: McpServer,
  env: Env,
  origin: string,
  request: Request,
  ctx: Pick<ExecutionContext, 'waitUntil'> & TracingContext,
  notice: { type: 'text'; text: string },
) {
  server.registerTool(
    comparePlacesTool,
    {
      title: 'Compare snow and model forecasts near mountains and ski resorts',
      description,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ places, lang = 'ja', radius_km, period_hours, from_jst, to_jst, include_forecast, ...options }) => {
      const now = Date.now();
      const record = requestRecord(request);
      let outcome = 'error';
      try {
        // Resolve and validate every point before spending any provider allowance.
        const points = places.map(({ place_id, point }) => resolvePlace(place_id, lang, point));
        if (!include_forecast && Object.keys(options).length)
          throw new RangeError('Omit forecast_days, models and hourly when include_forecast is false.');
        const data = new SnowData(env.DB, origin, lang, now);
        record.readers.push(data);
        const observations = await data.comparePlaces(points, {
          hours: period_hours,
          radiusKm: radius_km,
          from: from_jst,
          to: to_jst,
        });
        const forecasts = include_forecast
          ? await comparisonForecasts(env, points, options, request, ctx, origin, lang, now)
          : undefined;
        const result = {
          ...observations,
          places: observations.places.map((place, i) => (forecasts ? { ...place, forecast: forecasts[i] } : place)),
        };
        outcome = forecasts?.some((f) => f.status !== 'ok') || observations.totalsError ? 'partial' : 'ok';
        return {
          structuredContent: result,
          content: [{ type: 'text' as const, text: JSON.stringify(result) }, notice],
        };
      } catch (error) {
        if (!(error instanceof RangeError)) logError('mcp.tool', error, ctx);
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: error instanceof RangeError ? error.message : 'Place comparison unavailable.',
            },
          ],
        };
      } finally {
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [comparePlacesTool],
            blobs: [outcome, record.cache ?? 'bypass'],
            doubles: [Date.now() - now],
          });
        } catch {}
      }
    },
  );
}
