import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  SnowData, dailyHistoryDefaultDays, dailyHistoryLimitDays, defaultHistoryHours, defaultNearbyRadiusKm, defaultResultLimit,
  defaultSnowfallHours, defaultStatisticsHours, maxCompareStations, maxNearbyRadiusKm, maxResultLimit, minCompareStations,
  snowDepthChangeHours, snowfallHours,
} from "@powdercrawl/snow-data/query";
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from "@powdercrawl/snow-data/query/filters";
import { historyLimitHours } from "@powdercrawl/snow-data/query/hourly-time";
import type { Env } from "../env";

const language = z.enum(["ja", "en"]).optional().describe("Language for citation URLs (default ja)");
const stationId = z.string().regex(/^\d{5}$/).describe("JMA station number from search_stations");
const region = z.string().min(1).max(maxRegionLength).optional().describe("Region or prefecture name or slug. Omit for all Japan.");
const queryLength = `Up to ${maxStationQueryLength} UTF-16 code units after NFKC normalization and trimming.`;
const stationQuery = z.string().refine(input => normalizeStationQuery(input) !== null, queryLength).describe(queryLength);
const limit = z.int().min(1).max(maxResultLimit).default(defaultResultLimit);
const snowfallPeriod = z.literal(snowfallHours).describe("Number of hours in the JMA rolling snowfall total.");
const citation = { url: z.url(), source: z.url() };
const station = z.object({
  id: stationId, name: z.string(), nameEn: z.string(), kana: z.string(),
  prefecture: z.string(), prefectureId: z.string(), region: z.string(), regionId: z.string(),
  address: z.string(), latitude: z.number(), longitude: z.number(), elevation: z.number(), url: z.url(),
});
const metric = z.object({
  value: z.number().nullable(), unit: z.literal("cm"), quality: z.number().nullable().describe("JMA quality: 8 normal, 5 quasi-normal (qualify when citing), 4 or below excluded from ranking"),
  state: z.enum(["observed", "missing", "not_observed", "out_of_season", "no_phenomenon"]).describe("no_phenomenon is JMA’s observed -- symbol. The numeric value stays null."),
  sourceUrl: z.url().nullable(),
});
const time = z.string().nullable().describe("ISO 8601 timestamp with timezone, when available");
const observation = z.object({
  observedAt: time, fetchedAt: time, publishedAt: time, snowDepth: metric, snowfall24h: metric,
});
const snowfallRow = z.object({ station, observation, snowfall: metric });
const stationObservation = observation.extend({
  snowfall1h: metric.extend({
    observedAt: time.describe("End of the one-hour snowfall period. Cite this time for snowfall1h."),
    fetchedAt: time, publishedAt: time,
    qualitySystem: z.literal("amedas_aqc"),
    quality: z.number().nullable().describe("AMeDAS AQC flag: 0 normal, 1 quasi-normal (qualify when citing), 4 insufficient data. Other flags have no reportable value."),
  }).describe("Snowfall reported by JMA in centimetres over the hour ending at this metric’s observedAt. A missing value is unknown."),
});
const date = z.iso.date().describe("Calendar date in Japan (JST)");
const dailyObservation = z.object({
  date, observedAt: time, fetchedAt: time, publishedAt: time, snowDepthMax: metric,
  snowfall24hMax: metric.describe("Highest rolling 24-hour snowfall recorded during this JST day (cm)."),
});
const seasonSnowfall = metric.extend({
  startDate: date.nullable(), endDate: date, fetchedAt: z.string(), publishedAt: z.string(),
}).nullable().describe("JMA season snowfall total in cm through endDate, inclusive. Null before collection.");
const depthEndpoint = z.object({ observedAt: time, snowDepth: metric });
const depthChange = z.object({
  hours: z.literal(snowDepthChangeHours), value: z.number().nullable(), unit: z.literal("cm"),
  start: depthEndpoint, end: depthEndpoint,
  zeroAssumedAt: z.enum(["start", "end"]).nullable()
    .describe("Endpoint treated as 0 cm for this estimate. Its original reading remains missing."),
  observedSpan: z.object({ value: z.number(), start: depthEndpoint, end: depthEndpoint }).nullable()
    .describe("Net change in cm between the first and last valid readings available within a period with a missing endpoint. Cite their actual times."),
});
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function result<T extends object>(data: T | null) {
  if (data === null) {
    return { isError: true, content: [{ type: "text" as const, text: "Station not found. Use search_stations to look up its JMA number." }] };
  }
  return { structuredContent: { ...data }, content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function serverFor(db: D1Database, origin: string, allowQuery: () => Promise<boolean>) {
  const server = new McpServer({ name: "Powdercrawl", version: "0.1.0" });
  async function query<T extends object>(lang: "ja" | "en" | undefined, read: (data: SnowData) => Promise<T | null>) {
    if (!(await allowQuery())) {
      return { isError: true, content: [{ type: "text" as const, text: "Too many requests. Retry in 60 seconds." }] };
    }
    return result(await read(new SnowData(db, origin, lang)));
  }

  server.registerTool("search_stations", {
    title: "Search snow observation stations",
    description: "Find Japanese snow observation stations by number, name, region or Japanese address for powder skiing and snowboarding. Use the station number for subsequent observations.",
    annotations: readOnly,
    inputSchema: z.object({ query: stationQuery.optional(), region, limit, offset: z.int().min(0).default(0), lang: language }),
    outputSchema: z.object({ stations: z.array(station), total: z.number(), ...citation }),
  }, ({ lang, ...filters }) => query(lang, data => data.search(filters)));

  server.registerTool("find_nearby_stations", {
    title: "Find nearby snow observation stations",
    description: "Find active snow observation stations within a radius of a known latitude and longitude, nearest first. Distance is measured from the supplied coordinates to each station. Use station elevation and distance when discussing conditions near a resort or mountain.",
    annotations: readOnly,
    inputSchema: z.object({
      latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
      radius_km: z.number().positive().max(maxNearbyRadiusKm).default(defaultNearbyRadiusKm), limit, lang: language,
    }),
    outputSchema: z.object({
      stations: z.array(z.object({ station, distanceKm: z.number().nonnegative() })),
      total: z.int(), ...citation,
    }),
  }, ({ latitude, longitude, radius_km, limit, lang }) =>
    query(lang, data => data.nearby({ latitude, longitude, radiusKm: radius_km, limit })));

  server.registerTool("get_latest_observations", {
    title: "Get the latest snow observations",
    description: "Read the latest station snow depth, snowfall over 1, 3, 6, 12, 24, 48 and 72 hours, season snowfall total with its accumulation dates, and 3-day and 7-day snow depth changes. Report observation times in JST. Use observation.observedAt for snow depth and rolling totals. Cite 1-hour snowfall with observation.snowfall1h.observedAt and its AMeDAS quality. When zeroAssumedAt is set, label the change as an estimate using 0 cm for the missing endpoint. Use observedSpan and its dates to describe a change confirmed by observations. Cite the Web page and quality for hourly readings. Give the reporting end date for season totals. Flag quasi-normal values.",
    annotations: readOnly, inputSchema: z.object({ station_id: stationId, lang: language }),
    outputSchema: z.object({
      station, observation: stationObservation.extend({ snowfallPeriods: z.array(metric.extend({ hours: snowfallPeriod })) }),
      snowDepthChanges: z.array(depthChange), seasonSnowfall, ...citation,
    }),
  }, ({ station_id, lang }) => query(lang, data => data.latest(station_id)));

  server.registerTool("get_observation_history", {
    title: "Get snow observation history",
    description: `Read hourly snow depth and 1-hour and 24-hour snowfall for the last 1–${historyLimitHours} hours (default ${defaultHistoryHours}). Use get_latest_observations for rolling snowfall totals reported by JMA. For hourly readings, report observedAt in JST. Use snowfall1h’s own observation time for 1-hour snowfall. Sum only consecutive hours with numeric AMeDAS readings of quality 0 or 1. Flag quality 1 and report gaps. For daily history, set interval to daily and request 1–${dailyHistoryLimitDays} completed JST days (default ${dailyHistoryDefaultDays}). Daily rows give maximum snow depth and the maximum rolling 24-hour snowfall during each day.`,
    annotations: readOnly,
    inputSchema: z.object({
      station_id: stationId, interval: z.enum(["hourly", "daily"]).default("hourly"),
      hours: z.int().min(1).max(historyLimitHours).optional().describe(`For hourly history only. Defaults to ${defaultHistoryHours}.`),
      days: z.int().min(1).max(dailyHistoryLimitDays).optional().describe(`For daily history only. Defaults to ${dailyHistoryDefaultDays}.`),
      lang: language,
    }).refine(input => input.interval === "daily" ? input.hours === undefined : input.days === undefined,
      "Use days with daily history and hours with hourly history."),
    outputSchema: z.object({
      station, observations: z.array(z.union([stationObservation, dailyObservation])),
      availableFrom: z.string().nullable(), availableTo: z.string().nullable(),
      interval: z.literal("daily").optional(), hours: z.int().optional(), days: z.int().optional(), ...citation,
    }),
  }, ({ station_id, interval, hours, days, lang }) => interval === "daily"
    ? query(lang, data => data.dailyHistory(station_id, days))
    : query(lang, data => data.history(station_id, hours)));

  server.registerTool("get_rankings", {
    title: "Rank stations by snowfall",
    description: `Rank stations by rolling snowfall across Japan, one region or prefecture. Use period_hours for 3, 6, 12, 24, 48 or 72 hours (default ${defaultSnowfallHours}). Each row's reading is the selected period's snowfall at the common observedAt. Report that time in JST. Equal totals share a rank. Qualify readings with CSV quality 5.`,
    annotations: readOnly, inputSchema: z.object({ region, period_hours: snowfallPeriod.default(defaultSnowfallHours), limit, lang: language }),
    outputSchema: z.object({
      rows: z.array(z.object({ rank: z.int(), station, observation, reading: metric })), observedAt: time, hours: snowfallPeriod,
      total: z.int(), eligible: z.int(), excluded: z.int(), ...citation,
    }),
  }, ({ lang, period_hours, ...filters }) => query(lang, data => data.rankings({ ...filters, hours: period_hours })));

  server.registerTool("compare_stations", {
    title: "Compare snow observations across stations",
    description: "Compare snow depth and rolling snowfall at selected stations at a common observation time. Look up their JMA numbers with search_stations or find_nearby_stations. Report the common observedAt in JST, and each station’s readings and quality.",
    annotations: readOnly,
    inputSchema: z.object({
      station_ids: z.array(stationId).min(minCompareStations).max(maxCompareStations).refine(ids => new Set(ids).size === ids.length, "Use distinct station numbers."),
      period_hours: snowfallPeriod.default(defaultSnowfallHours), lang: language,
    }),
    outputSchema: z.object({
      rows: z.array(snowfallRow), missingStationIds: z.array(stationId), observedAt: time, hours: snowfallPeriod, ...citation,
    }),
  }, ({ station_ids, period_hours, lang }) => query(lang, data => data.compare(station_ids, period_hours)));

  server.registerTool("get_statistics", {
    title: "Get snow depth statistics",
    description: `Summarize hourly snow depth at one station over the last 1–${historyLimitHours} hours (default ${defaultStatisticsHours}). Minimum, maximum and mean use numeric observations with CSV quality 8 or 5. Cite the time span, valid and expected counts, coverage and any quasi-normal observations. Report lastValidObservedAt in JST for the last valid reading.`,
    annotations: readOnly,
    inputSchema: z.object({ station_id: stationId, hours: z.int().min(1).max(historyLimitHours).default(defaultStatisticsHours), lang: language }),
    outputSchema: z.object({
      station, hours: z.int(), start: time, end: time, unit: z.literal("cm"),
      snowDepth: z.object({
        min: z.number().nullable(), max: z.number().nullable(), mean: z.number().nullable(),
        validCount: z.int(), expectedCount: z.int(), coverage: z.number().min(0).max(1), quasiNormalCount: z.int(),
      }),
      lastValidObservedAt: time, historyUrl: z.url(), ...citation,
    }),
  }, ({ station_id, hours, lang }) => query(lang, data => data.statistics(station_id, hours)));

  server.registerTool("search_observations", {
    title: "Filter stations by snow depth and snowfall",
    description: "Find stations matching all supplied bounds on elevation (m), snow depth (cm) and rolling snowfall (cm) at the latest common observation time. Bounds are inclusive. Choose the snowfall period and sort metric. Report the common observedAt in JST, and cite the station and quality for each result.",
    annotations: readOnly,
    inputSchema: z.object({
      region, min_elevation: z.number().optional(), max_elevation: z.number().optional(),
      min_snow_depth: z.number().nonnegative().optional(), max_snow_depth: z.number().nonnegative().optional(),
      min_snowfall: z.number().nonnegative().optional(), max_snowfall: z.number().nonnegative().optional(),
      period_hours: snowfallPeriod.default(defaultSnowfallHours), sort: z.enum(["snowfall", "snow_depth"]).default("snowfall"),
      order: z.enum(["asc", "desc"]).default("desc"), limit, lang: language,
    }).refine(f => f.min_elevation === undefined || f.max_elevation === undefined || f.min_elevation <= f.max_elevation, "min_elevation must be at most max_elevation.")
      .refine(f => f.min_snow_depth === undefined || f.max_snow_depth === undefined || f.min_snow_depth <= f.max_snow_depth, "min_snow_depth must be at most max_snow_depth.")
      .refine(f => f.min_snowfall === undefined || f.max_snowfall === undefined || f.min_snowfall <= f.max_snowfall, "min_snowfall must be at most max_snowfall."),
    outputSchema: z.object({ rows: z.array(snowfallRow), observedAt: time, hours: snowfallPeriod, total: z.int(), ...citation }),
  }, ({ lang, region, min_elevation, max_elevation, min_snow_depth, max_snow_depth, min_snowfall, max_snowfall, period_hours, sort, order, limit }) =>
    query(lang, data => data.searchObservations({
      region, minElevation: min_elevation, maxElevation: max_elevation, minSnowDepth: min_snow_depth,
      maxSnowDepth: max_snow_depth, minSnowfall: min_snowfall, maxSnowfall: max_snowfall, hours: period_hours, sort, order, limit,
    })));
  return server;
}

export function serveMcp(request: Request, env: Env, ctx: ExecutionContext, rateLimitKey: string) {
  const origin = new URL(request.url).origin;
  // The HTTP limiter has already counted one call. Claim it before any batch handler can await.
  let firstQuery = true;
  async function allowQuery() {
    if (firstQuery) {
      firstQuery = false;
      return true;
    }
    return (await env.REQUEST_LIMIT.limit({ key: rateLimitKey })).success;
  }
  return createMcpHandler(() => serverFor(env.DB, origin, allowQuery), {
    // Public read-only data without credentials: a browser Origin grants nothing a plain HTTP client lacks.
    allowedOriginHostnames: "*",
  })(request, env, ctx);
}
