import {
  hostHeaderValidationResponse,
  isLegacyRequest,
  localhostAllowedHostnames,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import {
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  defaultNearbyRadiusKm,
  defaultResultLimit,
  defaultSnowfallHours,
  defaultStatisticsHours,
  maxCompareStations,
  maxNearbyRadiusKm,
  maxResultLimit,
  minCompareStations,
  precipitationHours,
  SnowData,
  snowDepthChangeHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from '@powdercrawl/snow-data/query/filters';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import type { Env } from '../env';
import { cacheKey, edgeCacheControl } from '../web/cache';

const language = z.enum(['ja', 'en']).optional().describe('Language for citation URLs (default ja)');
const stationId = z
  .string()
  .regex(/^\d{5}$/)
  .describe('JMA station number from search_stations');
const element = z
  .enum(['snow_depth', 'precipitation', 'temperature', 'wind'])
  .optional()
  .describe('Only stations equipped for this element. Omit for all stations.');
const region = z
  .string()
  .min(1)
  .max(maxRegionLength)
  .optional()
  .describe('Region or prefecture name or slug. Omit for all Japan.');
const queryLength = `Up to ${maxStationQueryLength} UTF-16 code units after NFKC normalization and trimming.`;
const stationQuery = z
  .string()
  .refine((input) => normalizeStationQuery(input) !== null, queryLength)
  .describe(queryLength);
const limit = z.int().min(1).max(maxResultLimit).default(defaultResultLimit);
const snowfallPeriod = z.literal(snowfallHours).describe('Number of hours in the JMA rolling snowfall total.');
const citation = { url: z.url(), source: z.url() };
const sensorSite = z.object({
  address: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
});
const station = z.object({
  sensorSites: z.object({ temperature: sensorSite.optional(), wind: sensorSite.optional() }).optional(),
  id: stationId,
  elements: z.array(z.string()),
  name: z.string(),
  nameEn: z.string(),
  kana: z.string(),
  prefecture: z.string(),
  prefectureId: z.string(),
  region: z.string(),
  regionId: z.string(),
  address: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
  url: z.url(),
});
const metric = z.object({
  value: z.number().nullable(),
  unit: z.literal('cm'),
  quality: z
    .number()
    .nullable()
    .describe('JMA quality: 8 normal, 5 quasi-normal (qualify when citing), 4 or below excluded from ranking'),
  state: z
    .enum(['observed', 'missing', 'not_observed', 'out_of_season', 'no_phenomenon'])
    .describe('no_phenomenon is JMA’s observed -- symbol. The numeric value stays null.'),
  sourceUrl: z.url().nullable(),
});
const time = z.string().nullable().describe('ISO 8601 timestamp with timezone, when available');
const weatherReading = z.object({
  value: z.number().nullable(),
  unit: z.enum(['°C', 'm/s']),
  quality: z.int().nullable(),
  state: z.enum(['observed', 'missing', 'not_observed']),
});
const directionReading = weatherReading.extend({ value: z.string().nullable(), unit: z.literal('compass') });
const extremeReading = weatherReading.extend({
  occurredAt: time,
  timeQuality: z.int().nullable(),
  sourceUrl: z.url().nullable(),
  direction: z.string().nullable().optional(),
  directionQuality: z.int().nullable().optional(),
});
const weatherFields = {
  weather: z
    .object({
      observedAt: time,
      fetchedAt: time,
      publishedAt: time,
      sourceUrl: z.url().nullable(),
      qualitySystem: z.literal('amedas_aqc'),
      temperature: weatherReading.optional(),
      windDirection: directionReading.optional(),
      windSpeed: weatherReading.optional(),
    })
    .optional(),
  dayExtremes: z
    .object({
      reportingDate: z.iso.date().nullable(),
      asOf: time,
      qualitySystem: z.literal('jma_csv'),
      temperatureMax: extremeReading.optional(),
      temperatureMin: extremeReading.optional(),
      windMax: extremeReading.optional(),
      gustMax: extremeReading.optional(),
    })
    .optional(),
};
const weatherObservation = z.object({ observedAt: time, fetchedAt: time, publishedAt: time, ...weatherFields });
const observation = z.object({
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  snowDepth: metric,
  snowfall24h: metric,
});
const precipitationMetric = metric.extend({ unit: z.literal('mm') });
const precipitationObservation = weatherObservation.extend({
  precipitationPeriods: z.array(precipitationMetric.extend({ hours: z.literal(precipitationHours) })),
  precipitationDate: z.iso
    .date()
    .nullable()
    .describe('JST date of precipitationToday. A midnight observation closes the previous day.'),
  precipitationToday: precipitationMetric.describe('Precipitation since the start of this JST reporting day, in mm.'),
});
const snowfallRow = z.object({ station, observation, snowfall: metric });
const stationObservation = observation.extend({
  snowfall1h: metric
    .extend({
      observedAt: time.describe('End of the one-hour snowfall period. Cite this time for snowfall1h.'),
      fetchedAt: time,
      publishedAt: time,
      qualitySystem: z.literal('amedas_aqc'),
      quality: z
        .number()
        .nullable()
        .describe(
          'AMeDAS AQC flag: 0 normal, 1 quasi-normal (qualify when citing), 4 insufficient data. Other flags have no reportable value.',
        ),
    })
    .describe(
      'Snowfall reported by JMA in centimetres over the hour ending at this metric’s observedAt. A missing value is unknown.',
    ),
});
const date = z.iso.date().describe('Calendar date in Japan (JST)');
const dailyRain = z.object({
  date,
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  precipitationTotal: precipitationMetric.extend({ fetchedAt: time, publishedAt: time }),
});
const dailyObservation = dailyRain.extend({
  date,
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  snowDepthMax: metric,
  snowfall24hMax: metric.describe('Highest rolling 24-hour snowfall recorded during this JST day (cm).'),
});
const seasonSnowfall = metric
  .extend({
    startDate: date.nullable(),
    endDate: date,
    fetchedAt: z.string(),
    publishedAt: z.string(),
  })
  .nullable()
  .describe('JMA season snowfall total in cm through endDate, inclusive. Null before collection.');
const depthEndpoint = z.object({ observedAt: time, snowDepth: metric });
const depthChange = z.object({
  hours: z.literal(snowDepthChangeHours),
  value: z.number().nullable(),
  unit: z.literal('cm'),
  start: depthEndpoint,
  end: depthEndpoint,
  zeroAssumedAt: z
    .enum(['start', 'end'])
    .nullable()
    .describe('Endpoint treated as 0 cm for this estimate. Its original reading remains missing.'),
  observedSpan: z
    .object({ value: z.number(), start: depthEndpoint, end: depthEndpoint })
    .nullable()
    .describe(
      'Net change in cm between the first and last valid readings available within a period with a missing endpoint. Cite their actual times.',
    ),
});
function nonSnowObservation(row: z.infer<typeof precipitationObservation>, rain: boolean) {
  const {
    observedAt,
    fetchedAt,
    publishedAt,
    weather,
    dayExtremes,
    precipitationPeriods,
    precipitationDate,
    precipitationToday,
  } = row;
  return {
    observedAt,
    fetchedAt,
    publishedAt,
    ...(rain && { precipitationPeriods, precipitationDate, precipitationToday }),
    ...(weather && { weather }),
    ...(dayExtremes && { dayExtremes }),
  };
}

const weatherDescription =
  ' When available, weather reports temperature (°C) on the hour. Wind speed (m/s) and wind direction (where the wind comes from) are averages over the 10 minutes ending at weather.observedAt. dayExtremes contains JMA’s highest/lowest temperature, maximum 10-minute mean wind speed and maximum gust so far on reportingDate (JST), through asOf. Cite occurredAt and the direction at each wind extreme. Keep AMeDAS AQC separate from CSV quality. Midnight CSVs close the previous day.';

const resortHint =
  'No matching station measures snow depth. For a ski resort or mountain, resolve its coordinates and call find_nearby_stations with element "snow_depth". Report each station\'s elevation and distance.';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function result<T extends object>(data: T | null) {
  if (data === null) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: 'Station not found. Use search_stations to look up its JMA number.' }],
    };
  }
  return { structuredContent: { ...data }, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

function serverFor(env: Env, ctx: ExecutionContext, origin: string, allowQuery: () => Promise<boolean>) {
  const server = new McpServer({ name: 'Powdercrawl', version: '0.1.0' });
  function registerTool<Input extends { lang?: 'ja' | 'en' }>(
    name: string,
    config: { title: string; description: string; inputSchema: z.ZodType<Input>; outputSchema: z.ZodType },
    read: (data: SnowData, args: Input) => Promise<object | null>,
  ) {
    server.registerTool(name, { ...config, annotations: readOnly }, async (args) => {
      const started = performance.now();
      let outcome = 'error';
      let cacheStatus = 'bypass';
      try {
        if (!(await allowQuery())) {
          outcome = 'rate_limited';
          return { isError: true, content: [{ type: 'text', text: 'Too many requests. Retry in 60 seconds.' }] };
        }
        const now = Date.now();
        const edge = typeof caches !== 'undefined' ? caches.default : undefined;
        // Validated arguments, with defaults applied, identify the result. The key follows the
        // same publication generation and time windows as the Web pages that cite the data.
        const keyUrl = new URL('/mcp/tools/' + name, origin);
        keyUrl.searchParams.set('args', JSON.stringify(args));
        const key = edge ? await cacheKey(env, keyUrl, now, { format: 'mcp', season: true }) : null;
        const cached = edge && key ? await edge.match(key) : undefined;
        if (cached) {
          // Release reports tell an edge answer from a missing query log by this line.
          console.log(JSON.stringify({ operation: 'mcp.cache_hit', rowsRead: 0, rowsWritten: 0 }));
          cacheStatus = 'hit';
          outcome = 'ok';
          return (await cached.json()) as ReturnType<typeof result>;
        }
        const response = result(await read(new SnowData(env.DB, origin, args.lang, now), args));
        if (!response.isError) {
          outcome = 'ok';
          if (edge && key) {
            cacheStatus = 'miss';
            ctx.waitUntil(edge.put(key, Response.json(response, { headers: { 'Cache-Control': edgeCacheControl } })));
          }
        }
        return response;
      } finally {
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [name],
            blobs: [outcome, cacheStatus],
            doubles: [performance.now() - started],
          });
        } catch {
          // Telemetry must preserve the result of the tool call, including its original error.
        }
      }
    });
  }

  registerTool(
    'search_stations',
    {
      title: 'Search observation stations',
      description:
        'Find Japanese snow, precipitation, temperature and wind observation stations by number, name, region or Japanese address for powder skiing and snowboarding. Use the station number for subsequent observations. For a ski resort or mountain name, resolve its coordinates and call find_nearby_stations with element "snow_depth".',
      inputSchema: z.object({
        query: stationQuery.optional(),
        region,
        element,
        limit,
        offset: z.int().min(0).default(0),
        lang: language,
      }),
      outputSchema: z.object({
        stations: z.array(station),
        total: z.number(),
        ...citation,
        hint: z.string().optional().describe('Next step when no matching station measures snow depth'),
      }),
    },
    async (data, filters) => {
      const found = await data.search(filters);
      // Resort and mountain names rarely match a station, or match one without snow depth (Niseko).
      // Point the AI client to a coordinate search instead of letting the answer stop here.
      // Powdercrawl keeps no resort master data (docs/product.md), so the client resolves the coordinates.
      const snowless =
        filters.query !== undefined &&
        !filters.element &&
        !found.stations.some((s) => s.elements.includes('snow_depth'));
      return snowless ? { ...found, hint: resortHint } : found;
    },
  );

  registerTool(
    'find_nearby_stations',
    {
      title: 'Find nearby observation stations',
      description:
        'Find active snow and precipitation observation stations within a radius of a known latitude and longitude, nearest first. Distance is measured from the supplied coordinates to each station. Use station elevation and distance when discussing conditions near a resort or mountain.',
      inputSchema: z.object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        radius_km: z.number().positive().max(maxNearbyRadiusKm).default(defaultNearbyRadiusKm),
        element,
        limit,
        lang: language,
      }),
      outputSchema: z.object({
        stations: z.array(z.object({ station, distanceKm: z.number().nonnegative() })),
        total: z.int(),
        ...citation,
      }),
    },
    (data, { latitude, longitude, radius_km, element, limit }) =>
      data.nearby({ latitude, longitude, radiusKm: radius_km, element, limit }),
  );

  registerTool(
    'get_latest_observations',
    {
      title: 'Get latest station observations',
      description:
        'Report snowfall first (cm), followed by precipitation (mm). precipitationPeriods contains official rolling totals, and precipitationToday the JST reporting-day total. Precipitation-only stations return these precipitation fields. At snow stations, read the latest station snow depth, snowfall over 1, 3, 6, 12, 24, 48 and 72 hours, season snowfall total with its accumulation dates, and 3-day and 7-day snow depth changes. Report observation times in JST. Use observation.observedAt for snow depth and rolling totals. Cite 1-hour snowfall with observation.snowfall1h.observedAt and its AMeDAS quality. When zeroAssumedAt is set, label the change as an estimate using 0 cm for the missing endpoint. Use observedSpan and its dates to describe a change confirmed by observations. Cite the Web page and quality for hourly readings. Give the reporting end date for season totals. Flag quasi-normal values.' +
        weatherDescription,
      inputSchema: z.object({ station_id: stationId, lang: language }),
      outputSchema: z.object({
        station,
        observation: z.union([
          stationObservation.extend({
            snowfallPeriods: z.array(metric.extend({ hours: snowfallPeriod })),
            ...precipitationObservation.shape,
          }),
          precipitationObservation,
          weatherObservation,
        ]),
        snowDepthChanges: z.array(depthChange).optional(),
        seasonSnowfall: seasonSnowfall.optional(),
        ...citation,
      }),
    },
    async (data, { station_id }) => {
      const result = await data.latest(station_id);
      if (!result || result.station.elements.includes('snow_depth')) return result;
      return {
        station: result.station,
        observation: nonSnowObservation(result.observation, result.station.elements.includes('precipitation')),
        source: result.source,
        url: result.url,
      };
    },
  );

  registerTool(
    'get_observation_history',
    {
      title: 'Get station observation history',
      description:
        `Report snowfall first (cm), followed by precipitation (mm). Each hourly row has the rolling precipitation totals and reporting-day total. Each daily row has precipitationTotal for the completed JST date. Snow stations also report hourly snow depth and 1-hour and 24-hour snowfall for the last 1–${historyLimitHours} hours (default ${defaultHistoryHours}). Use get_latest_observations for rolling snowfall totals reported by JMA. For hourly readings, report observedAt in JST. Use snowfall1h’s own observation time for 1-hour snowfall. Sum only consecutive hours with numeric AMeDAS readings of quality 0 or 1. Flag quality 1 and report gaps. For daily history, set interval to daily and request 1–${dailyHistoryLimitDays} completed JST days (default ${dailyHistoryDefaultDays}). Daily rows give maximum snow depth and the maximum rolling 24-hour snowfall during each day.` +
        weatherDescription,
      inputSchema: z
        .object({
          station_id: stationId,
          interval: z.enum(['hourly', 'daily']).default('hourly'),
          hours: z
            .int()
            .min(1)
            .max(historyLimitHours)
            .optional()
            .describe(`For hourly history only. Defaults to ${defaultHistoryHours}.`),
          days: z
            .int()
            .min(1)
            .max(dailyHistoryLimitDays)
            .optional()
            .describe(`For daily history only. Defaults to ${dailyHistoryDefaultDays}.`),
          lang: language,
        })
        .refine(
          (input) => (input.interval === 'daily' ? input.hours === undefined : input.days === undefined),
          'Use days with daily history and hours with hourly history.',
        ),
      outputSchema: z.object({
        station,
        observations: z.array(
          z.union([
            stationObservation.extend(precipitationObservation.shape),
            precipitationObservation,
            dailyObservation,
            dailyRain,
            weatherObservation,
          ]),
        ),
        availableFrom: z.string().nullable(),
        availableTo: z.string().nullable(),
        interval: z.literal('daily').optional(),
        hours: z.int().optional(),
        days: z.int().optional(),
        ...citation,
      }),
    },
    async (data, { station_id, interval, hours, days }) => {
      if (interval === 'daily') {
        const result = await data.dailyHistory(station_id, days);
        if (!result || result.station.elements.includes('snow_depth')) return result;
        if (!result.station.elements.includes('precipitation')) {
          return { ...result, observations: [], availableFrom: null, availableTo: null, url: result.station.url };
        }
        return {
          ...result,
          observations: result.observations.map(({ date, observedAt, fetchedAt, publishedAt, precipitationTotal }) => ({
            date,
            observedAt,
            fetchedAt,
            publishedAt,
            precipitationTotal,
          })),
        };
      }
      const result = await data.history(station_id, hours);
      if (!result || result.station.elements.includes('snow_depth')) return result;
      return {
        ...result,
        observations: result.observations.map((row) =>
          nonSnowObservation(row, result.station.elements.includes('precipitation')),
        ),
      };
    },
  );

  registerTool(
    'get_rankings',
    {
      title: 'Rank stations by snowfall',
      description: `Rank stations by rolling snowfall across Japan, one region or prefecture. Use period_hours for 3, 6, 12, 24, 48 or 72 hours (default ${defaultSnowfallHours}). Each row's reading is the selected period's snowfall at the common observedAt. Report that time in JST. Equal totals share a rank. Qualify readings with CSV quality 5.`,
      inputSchema: z.object({
        region,
        period_hours: snowfallPeriod.default(defaultSnowfallHours),
        limit,
        lang: language,
      }),
      outputSchema: z.object({
        rows: z.array(z.object({ rank: z.int(), station, observation, reading: metric })),
        observedAt: time,
        hours: snowfallPeriod,
        total: z.int(),
        eligible: z.int(),
        excluded: z.int(),
        ...citation,
      }),
    },
    (data, { region, limit, period_hours }) => data.rankings({ region, limit, hours: period_hours }),
  );

  registerTool(
    'compare_stations',
    {
      title: 'Compare snow observations across stations',
      description:
        'Compare snow depth and rolling snowfall at selected stations at a common observation time. Look up their JMA numbers with search_stations or find_nearby_stations. Report the common observedAt in JST, and each station’s readings and quality.',
      inputSchema: z.object({
        station_ids: z
          .array(stationId)
          .min(minCompareStations)
          .max(maxCompareStations)
          .refine((ids) => new Set(ids).size === ids.length, 'Use distinct station numbers.'),
        period_hours: snowfallPeriod.default(defaultSnowfallHours),
        lang: language,
      }),
      outputSchema: z.object({
        rows: z.array(snowfallRow),
        missingStationIds: z.array(stationId),
        observedAt: time,
        hours: snowfallPeriod,
        ...citation,
      }),
    },
    (data, { station_ids, period_hours }) => data.compare(station_ids, period_hours),
  );

  registerTool(
    'get_statistics',
    {
      title: 'Get snow depth statistics',
      description: `Summarize hourly snow depth at one station over the last 1–${historyLimitHours} hours (default ${defaultStatisticsHours}). Minimum, maximum and mean use numeric observations with CSV quality 8 or 5. Cite the time span, valid and expected counts, coverage and any quasi-normal observations. Report lastValidObservedAt in JST for the last valid reading.`,
      inputSchema: z.object({
        station_id: stationId,
        hours: z.int().min(1).max(historyLimitHours).default(defaultStatisticsHours),
        lang: language,
      }),
      outputSchema: z.object({
        station,
        hours: z.int(),
        start: time,
        end: time,
        unit: z.literal('cm'),
        snowDepth: z.object({
          min: z.number().nullable(),
          max: z.number().nullable(),
          mean: z.number().nullable(),
          validCount: z.int(),
          expectedCount: z.int(),
          coverage: z.number().min(0).max(1),
          quasiNormalCount: z.int(),
        }),
        lastValidObservedAt: time,
        historyUrl: z.url(),
        ...citation,
      }),
    },
    (data, { station_id, hours }) => data.statistics(station_id, hours),
  );

  registerTool(
    'search_observations',
    {
      title: 'Filter stations by snow depth and snowfall',
      description:
        'Find stations matching all supplied bounds on elevation (m), snow depth (cm) and rolling snowfall (cm) at the latest common observation time. Bounds are inclusive. Choose the snowfall period and sort metric. Report the common observedAt in JST, and cite the station and quality for each result.',
      inputSchema: z
        .object({
          region,
          min_elevation: z.number().optional(),
          max_elevation: z.number().optional(),
          min_snow_depth: z.number().nonnegative().optional(),
          max_snow_depth: z.number().nonnegative().optional(),
          min_snowfall: z.number().nonnegative().optional(),
          max_snowfall: z.number().nonnegative().optional(),
          period_hours: snowfallPeriod.default(defaultSnowfallHours),
          sort: z.enum(['snowfall', 'snow_depth']).default('snowfall'),
          order: z.enum(['asc', 'desc']).default('desc'),
          limit,
          lang: language,
        })
        .refine(
          (f) => f.min_elevation === undefined || f.max_elevation === undefined || f.min_elevation <= f.max_elevation,
          'min_elevation must be at most max_elevation.',
        )
        .refine(
          (f) =>
            f.min_snow_depth === undefined || f.max_snow_depth === undefined || f.min_snow_depth <= f.max_snow_depth,
          'min_snow_depth must be at most max_snow_depth.',
        )
        .refine(
          (f) => f.min_snowfall === undefined || f.max_snowfall === undefined || f.min_snowfall <= f.max_snowfall,
          'min_snowfall must be at most max_snowfall.',
        ),
      outputSchema: z.object({
        rows: z.array(snowfallRow),
        observedAt: time,
        hours: snowfallPeriod,
        total: z.int(),
        ...citation,
      }),
    },
    (
      data,
      {
        region,
        min_elevation,
        max_elevation,
        min_snow_depth,
        max_snow_depth,
        min_snowfall,
        max_snowfall,
        period_hours,
        sort,
        order,
        limit,
      },
    ) =>
      data.searchObservations({
        region,
        minElevation: min_elevation,
        maxElevation: max_elevation,
        minSnowDepth: min_snow_depth,
        maxSnowDepth: max_snow_depth,
        minSnowfall: min_snowfall,
        maxSnowfall: max_snowfall,
        hours: period_hours,
        sort,
        order,
        limit,
      }),
  );
  return server;
}

export async function serveMcp(request: Request, env: Env, ctx: ExecutionContext, rateLimitKey: string) {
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
  const createServer = () => serverFor(env, ctx, origin, allowQuery);
  if (request.method === 'POST' && (await isLegacyRequest(request))) {
    // The Agents handler's responseMode only applies to modern requests.
    const hostname = new URL(origin).hostname;
    const localHosts = localhostAllowedHostnames();
    const allowedHosts = localHosts.includes(hostname)
      ? localHosts
      : hostname.endsWith('.workers.dev')
        ? [hostname]
        : undefined;
    const rejection = allowedHosts && hostHeaderValidationResponse(request, allowedHosts);
    const response = rejection ?? (await legacyJsonResponse(request, createServer()));
    response.headers.set('Access-Control-Allow-Origin', '*');
    return response;
  }
  return createMcpHandler(createServer, {
    // Only POSTs have already been classified. Let Agents handle preflights and legacy GET/DELETE.
    legacy: request.method === 'POST' ? 'reject' : 'stateless',
    // Public read-only data without credentials: a browser Origin grants nothing a plain HTTP client lacks.
    allowedOriginHostnames: '*',
  })(request, env, ctx);
}

async function legacyJsonResponse(request: Request, server: McpServer) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  let onAbort!: () => void;
  const aborted = new Promise<Response>((resolve) => {
    onAbort = () => resolve(new Response(null, { status: 499 }));
  });
  try {
    await server.connect(transport);
    if (request.signal.aborted) return new Response(null, { status: 499 });
    request.signal.addEventListener('abort', onAbort, { once: true });
    return await Promise.race([transport.handleRequest(request), aborted]);
  } catch {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal server error' } },
      { status: 500 },
    );
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    await server.close();
  }
}
