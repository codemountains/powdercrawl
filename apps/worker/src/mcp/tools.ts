import {
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  defaultNearbyRadiusKm,
  defaultSnowfallHours,
  defaultStatisticsHours,
  maxCompareStations,
  maxNearbyRadiusKm,
  minCompareStations,
  type SnowData,
} from '@powdercrawl/snow-data/query';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { z } from 'zod';
import {
  citation,
  dailyObservation,
  dailyRain,
  depthChange,
  element,
  language,
  limit,
  metric,
  observation,
  precipitationObservation,
  region,
  seasonSnowfall,
  snowfallPeriod,
  snowfallRow,
  station,
  stationId,
  stationObservation,
  stationQuery,
  time,
  weatherObservation,
} from './schemas';

export type RegisterTool = <Input extends { lang?: 'ja' | 'en' }>(
  name: string,
  config: { title: string; description: string; inputSchema: z.ZodType<Input>; outputSchema: z.ZodType },
  read: (data: SnowData, args: Input) => Promise<object | null>,
) => void;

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

export function registerTools(registerTool: RegisterTool) {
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
}
