import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { SnowData, dailyHistoryDefaultDays, dailyHistoryLimitDays, snowDepthChangeHours } from "@powdercrawl/snow-data/query";
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from "@powdercrawl/snow-data/query/filters";
import { historyLimitHours } from "@powdercrawl/snow-data/query/hourly-time";
import type { Env } from "../env";

const language = z.enum(["ja", "en"]).optional().describe("Language for citation URLs (default ja)");
const stationId = z.string().regex(/^\d{5}$/).describe("JMA station number from search_stations");
const region = z.string().min(1).max(maxRegionLength).optional().describe("Region or prefecture name or slug. Omit for all Japan.");
const queryLength = `Up to ${maxStationQueryLength} UTF-16 code units after NFKC normalization and trimming.`;
const stationQuery = z.string().refine(input => normalizeStationQuery(input) !== null, queryLength).describe(queryLength);
const limit = z.int().min(1).max(100).default(20);
const citation = { url: z.url(), source: z.url() };
const station = z.object({
  id: stationId, name: z.string(), nameEn: z.string(), kana: z.string(),
  prefecture: z.string(), prefectureId: z.string(), region: z.string(), regionId: z.string(),
  address: z.string(), latitude: z.number(), longitude: z.number(), elevation: z.number(), url: z.url(),
});
const metric = z.object({
  value: z.number().nullable(), unit: z.literal("cm"), quality: z.number().nullable().describe("JMA quality: 8 normal, 5 quasi-normal (qualify when citing), 4 or below excluded from ranking"),
  state: z.enum(["observed", "missing", "not_observed", "out_of_season", "no_phenomenon"]).describe("no_phenomenon is JMA’s observed -- symbol. The numeric value stays null."),
  freshness: z.enum(["fresh", "delayed", "stale", "missing", "not_observed", "out_of_season"]),
  sourceUrl: z.url().nullable(),
});
const time = z.string().nullable().describe("ISO 8601 timestamp with timezone, when available");
const observation = z.object({
  observedAt: time, fetchedAt: time, publishedAt: time, snowDepth: metric, snowfall24h: metric,
});
const stationObservation = observation.extend({
  snowfall1h: metric.extend({
    observedAt: time.describe("End of the one-hour snowfall period. Cite this time for snowfall1h."),
    fetchedAt: time, publishedAt: time,
    qualitySystem: z.literal("amedas_aqc"),
    quality: z.number().nullable().describe("AMeDAS AQC flag: 0 normal, 1 quasi-normal (qualify when citing), 4 insufficient data. Other flags have no reportable value."),
  }).describe("Official JMA snowfall in centimetres over the hour ending at this metric’s observedAt. A missing value is unknown."),
});
const date = z.iso.date().describe("Calendar date in Japan (JST)");
const dailyObservation = z.object({
  date, observedAt: time, fetchedAt: time, publishedAt: time, snowDepthMax: metric,
  snowfall24hMax: metric.describe("Highest rolling 24-hour snowfall recorded during this JST day (cm)."),
});
const seasonSnowfall = metric.extend({
  startDate: date.nullable(), endDate: date, fetchedAt: z.string(), publishedAt: z.string(),
}).nullable().describe("Official season snowfall total in cm through endDate, inclusive. Null before collection.");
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

function serverFor(db: D1Database, origin: string) {
  const server = new McpServer({ name: "Powdercrawl", version: "0.1.0" });
  const data = (lang?: "ja" | "en") => new SnowData(db, origin, lang);

  server.registerTool("search_stations", {
    description: "Find Japanese snow observation stations by number, name, region or Japanese address for powder skiing and snowboarding. Use the station number for subsequent observations.",
    annotations: readOnly,
    inputSchema: z.object({ query: stationQuery.optional(), region, limit, offset: z.int().min(0).default(0), lang: language }),
    outputSchema: z.object({ stations: z.array(station), total: z.number(), ...citation }),
  }, async ({ lang, ...filters }) => result(await data(lang).search(filters)));

  server.registerTool("get_latest_observations", {
    description: "Read the latest station snow depth, official 1-hour and 24-hour snowfall, season snowfall total with its accumulation dates, and 3-day and 7-day snow depth changes. Cite snowfall1h with its own observation time and AMeDAS quality. When zeroAssumedAt is set, label the change as an estimate using 0 cm for the missing endpoint. Use observedSpan and its dates to describe a change confirmed by observations. Cite the Web page, observation time, quality and freshness. Flag quasi-normal values.",
    annotations: readOnly, inputSchema: z.object({ station_id: stationId, lang: language }),
    outputSchema: z.object({ station, observation: stationObservation, snowDepthChanges: z.array(depthChange), seasonSnowfall, ...citation }),
  }, async ({ station_id, lang }) => result(await data(lang).latest(station_id)));

  server.registerTool("get_observation_history", {
    description: "Read hourly snow depth and official 1-hour and 24-hour snowfall for the last 1–336 hours (default 72). For a period total, sum snowfall1h only if every consecutive hour has a numeric reading with AMeDAS quality 0 or 1. Flag quality 1 and report any gaps. For daily history, set interval to daily and request 1–30 completed JST days (default 7). Daily rows give maximum snow depth and the maximum rolling 24-hour snowfall during each day.",
    annotations: readOnly,
    inputSchema: z.object({
      station_id: stationId, interval: z.enum(["hourly", "daily"]).default("hourly"),
      hours: z.int().min(1).max(historyLimitHours).optional().describe("For hourly history only. Defaults to 72."),
      days: z.int().min(1).max(dailyHistoryLimitDays).optional().describe(`For daily history only. Defaults to ${dailyHistoryDefaultDays}.`),
      lang: language,
    }).refine(input => input.interval === "daily" ? input.hours === undefined : input.days === undefined,
      "Use days with daily history and hours with hourly history."),
    outputSchema: z.object({
      station, observations: z.array(z.union([stationObservation, dailyObservation])),
      availableFrom: z.string().nullable(), availableTo: z.string().nullable(),
      interval: z.literal("daily").optional(), hours: z.int().optional(), days: z.int().optional(), ...citation,
    }),
  }, async ({ station_id, interval, hours, days, lang }) => interval === "daily"
    ? result(await data(lang).dailyHistory(station_id, days))
    : result(await data(lang).history(station_id, hours)));

  server.registerTool("get_rankings", {
    description: "Rank stations by official 24-hour fresh snowfall across Japan, one region or prefecture. Results share an observation time; equal values share a rank. Quality 5 requires a qualification.",
    annotations: readOnly, inputSchema: z.object({ region, limit, lang: language }),
    outputSchema: z.object({
      rows: z.array(z.object({ rank: z.int(), station, observation })), observedAt: time,
      total: z.int(), eligible: z.int(), excluded: z.int(), ...citation,
    }),
  }, async ({ lang, ...filters }) => result(await data(lang).rankings(filters)));
  return server;
}

export function serveMcp(request: Request, env: Env, ctx: ExecutionContext) {
  const origin = new URL(request.url).origin;
  return createMcpHandler(() => serverFor(env.DB, origin))(request, env, ctx);
}
