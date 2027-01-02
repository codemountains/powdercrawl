import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { amedas } from '@powdercrawl/snow-data/jma/hourly-snowfall';
import {
  dailyHistoryDefaultDays,
  dailyHistoryLimitDays,
  defaultHistoryHours,
  defaultNearbyRadiusKm,
  defaultNearbySnowLimit,
  defaultResultLimit,
  defaultSnowfallHours,
  defaultStatisticsHours,
  earlyMorningStartHourJst,
  maxCompareStations,
  maxNearbyRadiusKm,
  maxResultLimit,
  maxSnowfallTotalHours,
  minCompareStations,
  morningEndHourJst,
  morningStartHourJst,
  overnightStartHourJst,
  placePageSize,
  type SnowData,
  upperAirHistoryDays,
} from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import * as z from 'zod';
import { cloudCoverVariables, models, pressureTemperatures } from '../forecast/provider';
import {
  availableBound,
  citation,
  dailyObservation,
  dailyRain,
  depthChange,
  element,
  jstHour,
  jstTime,
  language,
  limit,
  metric,
  observation,
  placeCredits,
  placeId,
  placeQuery,
  precipitationObservation,
  region,
  seasonSnowfall,
  selectedHourlyRow,
  snowfallPeriod,
  snowfallRow,
  snowPlace,
  station,
  stationId,
  stationObservation,
  stationQuery,
  time,
  upperAirHistory,
  upperAirPressure,
  upperAirSnapshot,
  weatherObservation,
  wmoStationId,
} from './schemas';

export interface ToolConfig<Input> {
  title: string;
  description: string;
  inputSchema: StandardSchemaWithJSON<unknown, Input>;
  outputSchema: StandardSchemaWithJSON;
}

export type RegisterTool = <Input extends { lang?: 'ja' | 'en' }>(
  name: string,
  config: ToolConfig<Input>,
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

const selectedSnowfall =
  'For period_hours read rows[].snowfall.value. The adjacent observation.snowfall24h always covers 24 hours.';

const tiedRanking = `Keep tied ranks: equal values share a rank, so never call one station the highest while another shares rank 1. omittedTiedStations counts stations past limit that share the last row's rank: when it is above 0, say how many more share it, or raise limit (up to ${maxResultLimit}) to list them. These stations are eligible, not excluded.`;
const omittedTiedStations = z.int().min(0).describe("Eligible stations past limit that share the last row's rank.");

export const snowfallTotalsSchema = z.object({
  start: jstTime.describe('Start of the period, not included. Pass as from_jst to read the same hours.'),
  end: jstTime.describe('Last hour included in every total. Pass as to_jst.'),
  hours: z.int().min(1).max(maxSnowfallTotalHours),
  latestPublishedAt: time.describe('Latest hour of 1-hour snowfall published for every station.'),
  unpublishedHours: z.array(jstTime),
  unit: z.literal('cm'),
  rows: z.array(
    z.object({
      rank: z.int().nullable().describe('Null when the station has no total.'),
      station,
      snowfall: z.object({
        value: z.number().nullable().describe('Total in cm. Null unless every hour has a usable reading.'),
        validCount: z.int(),
        expectedCount: z.int(),
        quasiNormalCount: z.int().describe('Hours with AMeDAS quality 1 (quasi-normal).'),
      }),
    }),
  ),
  total: z.int(),
  eligible: z.int(),
  excluded: z.int(),
  omittedTiedStations,
  missingStationIds: z.array(stationId).optional().describe('Requested IDs outside the active snow network.'),
  ...citation,
});

const pad = (hour: number) => String(hour).padStart(2, '0');

const resortHint =
  'No matching station measures snow depth. For a mountain or ski resort name, use get_nearby_snow. For coordinates, use find_nearby_stations with element "snow_depth". Report each station\'s elevation and distance.';

const historyElements = ['snowfall1h', 'precipitation1h', 'temperature', 'wind', 'presentWeather'] as const;
type HistoryElement = (typeof historyElements)[number];
/** The weather readings each element keeps. */
const weatherReadings = {
  temperature: ['temperature'],
  wind: ['windSpeed', 'windDirection'],
  presentWeather: ['presentWeather'],
} as const;
const find = (stationElement: string) =>
  `find a station with search_stations or find_nearby_stations and element "${stationElement}"`;
const unreported: Record<HistoryElement, [string[], string]> = {
  snowfall1h: [
    ['snow_depth'],
    `This station does not measure snow, so it reports no 1-hour snowfall. Omit "snowfall1h", or ${find('snow_depth')}.`,
  ],
  precipitation1h: [
    ['precipitation'],
    `This station does not measure precipitation. Omit "precipitation1h", or ${find('precipitation')}.`,
  ],
  temperature: [
    ['temperature'],
    `This station does not measure temperature. Omit "temperature", or ${find('temperature')}.`,
  ],
  wind: [['wind'], `This station does not measure wind. Omit "wind", or ${find('wind')}.`],
  presentWeather: [
    ['temperature', 'wind'],
    'This station reports no weather codes. Omit "presentWeather". For nearby weather use find_nearby_stations with weather_from_jst.',
  ],
};

type HistoryRow = NonNullable<Awaited<ReturnType<SnowData['history']>>>['observations'][number];

/** Keeps only the requested elements of an hourly history row, as they appear in the full row. */
function selectElements(row: HistoryRow, elements: HistoryElement[]) {
  const readings = elements.flatMap((name) =>
    name in weatherReadings ? weatherReadings[name as keyof typeof weatherReadings] : [],
  );
  const weather = row.weather && {
    observedAt: row.weather.observedAt,
    fetchedAt: row.weather.fetchedAt,
    publishedAt: row.weather.publishedAt,
    sourceUrl: row.weather.sourceUrl,
    qualitySystem: row.weather.qualitySystem,
    ...Object.fromEntries(readings.flatMap((name) => (row.weather?.[name] ? [[name, row.weather[name]]] : []))),
  };
  return {
    observedAt: row.observedAt,
    ...(elements.includes('snowfall1h') && { snowfall1h: row.snowfall1h }),
    ...(elements.includes('precipitation1h') && {
      precipitation1h: row.precipitationPeriods.find(({ hours }) => hours === 1),
    }),
    ...(readings.length > 0 && weather && { weather }),
  };
}

// Clients can retain an older tools/list and skill independently of the server version.
export const toolUpdate = {
  toolsRevision: '2027-01-03.1',
  addedOutputs: {
    show_avalanche_danger: ['announcedAt', 'expiresAt'],
    get_weather_forecast: ['data.modelMetadata', 'data.daily', 'data.daily_units', 'place', 'placeSources'],
  },
  addedTools: [
    'get_snowfall_totals',
    'get_upper_air_observations',
    'get_upper_air_history',
    'get_weather_forecast',
    'compare_places',
    'get_nearby_snow',
    'get_live_cameras',
    'show_avalanche_danger',
    'show_snow_cover',
    'show_weather_map',
  ],
  addedInputs: {
    get_weather_forecast: ['place_id', 'point'],
    get_observation_history: ['from_jst', 'to_jst', 'elements'],
  },
  historyElements,
  defaultForecastModels: models,
  addedForecastHourly: [...pressureTemperatures, ...cloudCoverVariables],
  note: 'If a needed tool or input is missing, the plugin or connector may have an older tool list.',
};

export function registerTools(registerTool: RegisterTool) {
  registerTool(
    'search_stations',
    {
      title: 'Search observation stations',
      description: [
        'Find a JMA station by name, number or Japanese address. Narrow by region and choose element="snow_depth" for depth or snowfall. For precipitation, temperature or wind, select the corresponding element.',
        'Check the name and prefecture, then pass stations[].id to the observation tool. For snow near a mountain or ski resort, pass its name to get_nearby_snow.',
      ].join(' '),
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
        hint: z
          .string()
          .optional()
          .describe('Guidance for snow questions when this unfiltered page has no snow station.'),
      }),
    },
    async (data, filters) => {
      const found = await data.search(filters);
      const snowless =
        filters.query !== undefined &&
        !filters.element &&
        !found.stations.some((s) => s.elements.includes('snow_depth'));
      return snowless ? { ...found, hint: resortHint } : found;
    },
  );

  registerTool(
    'list_regions',
    {
      title: 'List regions, prefectures and multi-prefecture areas',
      description: [
        'List the areas accepted by the region argument of search_stations, search_observations, get_rankings and get_snowfall_totals. Pass areas[].id as region.',
        'Regions and multi-prefecture areas list their prefectureIds. Multi-prefecture areas can overlap or span regions. Each prefecture lists its regionId. hokkaido is both a region and a prefecture.',
      ].join(' '),
      inputSchema: z.object({ lang: language }),
      outputSchema: z.object({
        areas: z.array(
          z.object({
            id: z.string().describe('Slug to pass as region.'),
            type: z.enum(['region', 'prefecture', 'multi_prefecture']),
            name: z.string(),
            nameEn: z.string(),
            kana: z.string(),
            regionId: z.string().optional().describe('Region that contains this prefecture.'),
            prefectureIds: z
              .array(z.string())
              .optional()
              .describe('Member prefectures of a region or multi-prefecture area.'),
          }),
        ),
        url: z.url().describe('Cite this Powdercrawl page of stations by area.'),
      }),
    },
    async (data) => data.areas(),
  );

  registerTool(
    'find_nearby_stations',
    {
      title: 'Find nearby observation stations',
      description: [
        'Find stations within radius_km of coordinates, nearest first. Use element="snow_depth" for snow or choose precipitation, temperature or wind. For snow near a named mountain or ski resort, use get_nearby_snow.',
        'To find nearby observed weather, pass weather_from_jst for one hour or add weather_to_jst for an inclusive range. A station qualifies if AMeDAS reports its weather code for any requested hour. Only JMA weather stations report one, not regional AMeDAS sites. Compare weatherMatch.reportedHours with weatherWindow.requestedHours. Cite weatherMatch.latest.sourceUrl with the reporting station, distance, latest code and label, quality and time. Use get_observation_history for earlier hours. A gap at the original site remains unknown. Zero matches means no weather code was found in this radius and period. A wider radius may find other stations.',
        'Use stations[].station.id for observations. Report distanceKm and elevation as context for the nearby site. For wind or temperature, distance is to station.sensorSites[element] when present, so use its elevation. Otherwise use station.elevation.',
      ].join(' '),
      inputSchema: z.object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        radius_km: z.number().positive().max(maxNearbyRadiusKm).default(defaultNearbyRadiusKm),
        element,
        weather_from_jst: jstHour
          .optional()
          .describe(
            `First weather observation hour in JST (YYYY-MM-DDTHH:00, e.g. 2026-12-07T21:00, or a returned time on the hour). Use a retained hour within the past ${historyLimitHours} hours.`,
          ),
        weather_to_jst: jstHour
          .optional()
          .describe('Last observation hour in JST, inclusive. Requires weather_from_jst. Omit for an exact hour.'),
        limit,
        lang: language,
      }),
      outputSchema: z.object({
        stations: z.array(
          z.object({
            station,
            distanceKm: z.number().nonnegative(),
            weatherMatch: z
              .object({
                reportedHours: z.int().positive(),
                latest: z.object({
                  observedAt: jstTime,
                  value: z.int(),
                  label: z.string().nullable(),
                  quality: z.int().describe('AMeDAS AQC flag: 0 normal, 1 quasi-normal, 4 insufficient data.'),
                  sourceUrl: z.url().describe('AMeDAS map for the latest matching hour.'),
                }),
              })
              .optional(),
          }),
        ),
        weatherWindow: z
          .object({
            from: jstTime,
            to: jstTime,
            requestedHours: z.int().positive(),
          })
          .optional()
          .describe('Inclusive weather search bounds, including for empty results.'),
        total: z.int(),
        ...citation,
      }),
    },
    (data, { latitude, longitude, radius_km, element, weather_from_jst, weather_to_jst, limit }) =>
      data.nearby({
        latitude,
        longitude,
        radiusKm: radius_km,
        element,
        weatherFromJst: weather_from_jst,
        weatherToJst: weather_to_jst,
        limit,
      }),
  );

  registerTool(
    'get_nearby_snow',
    {
      title: 'Get snow observations near a mountain or ski resort',
      description: [
        'Search the Powdercrawl mountain and ski resort catalogs with either query or place_id. An unambiguous official name returns nearby JMA snow stations, nearest first. A name shared with another place’s alias returns candidates. Identify the search point, flag estimates and report distanceKm and station elevation. Never attribute station readings to a summit or slope.',
        'For candidates, ask the user to choose by name, location and elevation, even for one partial match. Repeat with the chosen id as place_id and keep the search settings. For not_found, check the name. For no_stations, offer suggestedRadiusKm when available.',
        selectedSnowfall,
        'Cite url and the common observedAt in JST. Report observation.snowDepth and snowfall in cm with quality and gaps.',
      ].join(' '),
      inputSchema: z
        .object({
          query: placeQuery.optional(),
          place_id: placeId.optional(),
          point: z
            .enum(['upper', 'base'])
            .optional()
            .describe(
              'Ski resorts only. Set explicitly to prefer a resort when the query also names a mountain. Defaults to the upper area.',
            ),
          period_hours: snowfallPeriod.default(defaultSnowfallHours),
          radius_km: z.number().positive().max(maxNearbyRadiusKm).default(defaultNearbyRadiusKm),
          limit: z.int().min(1).max(maxResultLimit).default(defaultNearbySnowLimit).describe('Maximum station count.'),
          offset: z
            .int()
            .min(0)
            .default(0)
            .describe(`Skip this many place candidates. Each page holds up to ${placePageSize}.`),
          lang: language,
        })
        .refine(
          ({ query, place_id }) => (query === undefined) !== (place_id === undefined),
          'Pass either query or place_id.',
        ),
      outputSchema: z.object({
        status: z.enum(['not_found', 'candidates', 'no_stations', 'observations']),
        query: z.string().nullable(),
        place: snowPlace.nullable(),
        candidates: z.array(snowPlace),
        candidateTotal: z.int().nonnegative(),
        offset: z.int().nonnegative(),
        rows: z.array(snowfallRow.extend({ distanceKm: z.number().nonnegative() })),
        total: z.int().nonnegative().describe('Snow stations in the requested radius before limiting.'),
        observedAt: time,
        hours: snowfallPeriod,
        radiusKm: z.number().positive(),
        limit: z.int().positive(),
        suggestedRadiusKm: z.number().positive().nullable(),
        placeSources: placeCredits,
        ...citation,
      }),
    },
    (data, { query, place_id, point, period_hours, radius_km, limit, offset }) =>
      data.nearbySnow({ query, placeId: place_id, point, hours: period_hours, radiusKm: radius_km, limit, offset }),
  );

  registerTool(
    'get_latest_observations',
    {
      title: 'Get latest station observations',
      description: [
        'Get one station’s latest JMA observations. Use snowDepth for depth, snowfallPeriods for 3/6/12/24/48/72-hour totals at observation.observedAt, and snowfall1h at its own observedAt (cm).',
        'Read precipitationPeriods for rolling totals or precipitationToday for the JST day (mm). Temperature, wind, humidity, sunshine, weather and visibility use weather.observedAt, and the station omits elements it does not report. dayExtremes gives highs, lows, peak wind and gusts through asOf.',
        'For 3- or 7-day depth changes, select snowDepthChanges by hours (72 or 168) and cite the signed change and endpoints. Label the 0 cm assumption at zeroAssumedAt and cite observedSpan with its dates when available. Give seasonSnowfall.endDate for the season total.',
        'Cite url and the relevant JST times. Flag quasi-normal readings (AMeDAS 1, CSV 5). Forecasts and slope snow quality require separate evidence.',
      ].join(' '),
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
      description: [
        `Read hourly station history between whole JST hours. For a fixed period set from_jst and to_jst: rows exclude from_jst and include to_jst, so 21:00 to 06:00 returns 22:00 through 06:00, the hours get_snowfall_totals adds. Otherwise hours counts back from to_jst or the latest row. With from_jst or to_jst, every hour must be within the past ${historyLimitHours} hours.`,
        'For a snowfall total between chosen hours, such as overnight, use get_snowfall_totals instead of adding snowfall1h. To show when the snow fell or which hour is missing, set "elements":["snowfall1h"] for rows of snowfall1h alone. snowfall1h.quality is the AMeDAS flag: 0 normal, 1 quasi-normal (flag when citing).',
        'For temperature, wind, precipitation or rain during and after snowfall, set elements to what you need, such as ["snowfall1h","temperature","wind","precipitation1h","presentWeather"], and compare them on the same row. Omit elements for snow depth, humidity, sunshine, visibility or dayExtremes. Only JMA weather stations report weather codes; elsewhere rain is unknown, and precipitation or temperature alone does not show it. weather holds readings at the hour, not the day highs, lows and gusts in dayExtremes. For nearby weather use find_nearby_stations with weather_from_jst and optionally weather_to_jst, and name the reporting station.',
        'For completed days use interval="daily" and days. Read precipitationTotal and snowDepthMax. Each snowfall24hMax is a peak rolling total and adjacent days can overlap. Use hourly rows for temperature and wind.',
      ].join(' '),
      inputSchema: z
        .object({
          station_id: stationId,
          interval: z.enum(['hourly', 'daily']).default('hourly'),
          hours: z
            .int()
            .min(1)
            .max(historyLimitHours)
            .optional()
            .describe(
              `Hourly rows back from to_jst or the latest history hour. Defaults to ${defaultHistoryHours}. Do not combine with from_jst.`,
            ),
          from_jst: jstHour
            .optional()
            .describe(
              'Start hour in JST (YYYY-MM-DDTHH:00 or a returned time on the hour), excluded from the rows. Hourly only.',
            ),
          to_jst: jstHour
            .optional()
            .describe('End hour in JST, included. Defaults to the latest history hour. A later hour is rejected.'),
          elements: z
            .array(z.enum(historyElements))
            .min(1)
            .refine((list) => new Set(list).size === list.length, 'List each element once.')
            .optional()
            .describe(
              "Keep only these elements in each hourly row, with the row's observedAt. snowfall1h keeps 1-hour snowfall with its time, quality, state, publication and source, and adds unpublishedHours: report those hours as not yet published, not as missing. precipitation1h keeps 1-hour precipitation (mm). temperature, wind (10-minute mean speed and direction) and presentWeather keep those readings in weather, with its time, publication and source. A row without weather.presentWeather has no weather code for that hour. Each element needs a station that measures it. Omit for every element.",
            ),
          days: z
            .int()
            .min(1)
            .max(dailyHistoryLimitDays)
            .optional()
            .describe(
              `Completed JST days back from yesterday. Set interval to daily. Defaults to ${dailyHistoryDefaultDays}.`,
            ),
          lang: language,
        })
        .refine(
          (input) =>
            input.interval === 'daily'
              ? input.hours === undefined &&
                input.from_jst === undefined &&
                input.to_jst === undefined &&
                input.elements === undefined
              : input.days === undefined,
          'Use days with daily history, and hours, from_jst, to_jst or elements with hourly history.',
        )
        .refine(
          (input) => input.from_jst === undefined || input.hours === undefined,
          'Use from_jst or hours, not both.',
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
            selectedHourlyRow,
          ]),
        ),
        availableFrom: availableBound.describe('First hour or date with data from any source for this station.'),
        availableTo: availableBound.describe('Last hour or date with data from any source for this station.'),
        elements: z.array(z.enum(historyElements)).optional().describe('The only elements in each row, as requested.'),
        unpublishedHours: z
          .array(jstTime)
          .optional()
          .describe(
            'With "snowfall1h" in elements: hours whose 1-hour snowfall is not published yet. Their rows read missing until it is.',
          ),
        interval: z.literal('daily').optional(),
        hours: z.int().optional(),
        start: jstTime.optional().describe('Hourly: start of the period. The hour ending here is not included.'),
        end: jstTime.optional().describe('Hourly: last hour included.'),
        days: z.int().optional(),
        ...citation,
      }),
    },
    async (data, { station_id, interval, hours, days, from_jst, to_jst, elements }) => {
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
      const result = await data.history(station_id, hours, { from: from_jst, to: to_jst });
      if (!result) return result;
      const snow = result.station.elements.includes('snow_depth');
      if (elements) {
        for (const name of elements) {
          const [needs, message] = unreported[name];
          if (!needs.some((need) => result.station.elements.includes(need))) throw new RangeError(message);
        }
        const { observations, ...period } = result;
        return {
          ...period,
          // Precipitation comes from the JMA CSV pages. Every other element comes from the AMeDAS map.
          source: elements.includes('precipitation1h') ? result.source : amedas,
          elements,
          ...(elements.includes('snowfall1h') && {
            unpublishedHours: observations.flatMap(({ snowfall1h }) =>
              snowfall1h.publishedAt === null && snowfall1h.observedAt !== null ? [snowfall1h.observedAt] : [],
            ),
          }),
          observations: observations.map((row) => selectElements(row, elements)),
        };
      }
      if (snow) return result;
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
      description: [
        'Find where the most snow fell across Japan or within a region, prefecture or multi-prefecture area. Set period_hours for the JMA rolling snowfall total and limit for the number of stations. Use search_observations for depth or elevation filters.',
        'Cite rows[].rank and rows[].reading.value (cm) at the common observedAt in JST, with url. Flag CSV quality 5. eligible and excluded count stations before limit.',
        tiedRanking,
        `An empty ranking means no qualifying readings. The reference hour must be within the last ${comparisonWindowHours} hours.`,
      ].join(' '),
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
        omittedTiedStations,
        ...citation,
      }),
    },
    (data, { region, limit, period_hours }) => data.rankings({ region, limit, hours: period_hours }),
  );

  registerTool(
    'get_snowfall_totals',
    {
      title: 'Time-window snowfall',
      description: [
        `Time-window snowfall: total each snow station's 1-hour snowfall (cm) between whole JST hours, such as overnight or early morning, to find where the most snow fell. Rank Japan or a region, or pass station_ids to compare up to ${maxCompareStations} stations, including a single one.`,
        'The total excludes from_jst and includes to_jst: 21:00 to 06:00 adds the 9 readings for 22:00 through 06:00. It is snowfall, not a change in snow depth.',
        `Omitting from_jst starts at the latest ${overnightStartHourJst}:00 JST before the end. Omit to_jst to end at latestPublishedAt, the latest hour published for every station, and state that time. A period lasts 1–${maxSnowfallTotalHours} hours within the past ${historyLimitHours} hours.`,
        `For a night, set from_jst from the user's current JST date and time, because from ${overnightStartHourJst + 1}:00 the default start is tonight. A night starts at ${overnightStartHourJst}:00 and ends by ${pad(morningEndHourJst)}:00. “Last night” or “last night to this morning”: from_jst ${overnightStartHourJst}:00 yesterday, to_jst ${pad(morningEndHourJst)}:00 today, or omit to_jst until that hour is published. “Tonight”: ${overnightStartHourJst}:00 today; before ${pad(morningStartHourJst)}:00 it is the night that began yesterday, and from ${pad(morningStartHourJst)}:00 to ${overnightStartHourJst}:00 it has not begun, so say so. “Since last night”: ${overnightStartHourJst}:00 yesterday without to_jst. Beyond ${maxSnowfallTotalHours} hours, say so; for a station, add totals split at ${overnightStartHourJst}:00 today only if both are non-null; rankings cannot be added. Use the night of a date the user names. Never switch nights silently.`,
        `For “early morning” or “dawn”, set from_jst to the latest ${pad(earlyMorningStartHourJst)}:00 JST before the end.`,
        'A station has a total only when every hour has a numeric reading with AMeDAS quality 0 or 1. Other stations are excluded from a ranking and have a null rank and value when compared. Never report them as zero. unpublishedHours lists hours not yet published for any station.',
        'Cite start and end in JST, each value with validCount/expectedCount, eligible and excluded, and url. Flag quasiNormalCount when positive.',
        tiedRanking,
        'To read the same hours again, pass start and end as from_jst and to_jst: to get_snowfall_totals for other stations or a region, or to get_observation_history with that station_id and "elements":["snowfall1h"] for the hours behind one total.',
      ].join(' '),
      inputSchema: z
        .object({
          from_jst: jstHour
            .optional()
            .describe(
              `Start hour in JST (YYYY-MM-DDTHH:00 or a returned time on the hour), excluded from the total. Defaults to the latest ${overnightStartHourJst}:00 before the end.`,
            ),
          to_jst: jstHour
            .optional()
            .describe('End hour in JST, included. Defaults to the latest published hour. A later hour is rejected.'),
          station_ids: z
            .array(stationId)
            .min(1)
            .max(maxCompareStations)
            .refine((ids) => new Set(ids).size === ids.length, 'Use distinct station numbers.')
            .optional()
            .describe('Compare these snow stations instead of ranking. Do not combine with region or limit.'),
          region,
          limit: z
            .int()
            .min(1)
            .max(maxResultLimit)
            .optional()
            .describe(`Ranked stations to return. Defaults to ${defaultResultLimit}.`),
          lang: language,
        })
        .refine(
          (input) => input.station_ids === undefined || (input.region === undefined && input.limit === undefined),
          'Use station_ids without region or limit.',
        ),
      outputSchema: snowfallTotalsSchema,
    },
    (data, { from_jst, to_jst, station_ids, region, limit }) =>
      data.snowfallTotals({ from: from_jst, to: to_jst, stationIds: station_ids, region, limit }),
  );

  registerTool(
    'compare_stations',
    {
      title: 'Compare snow observations across stations',
      description: [
        `Compare snow depth and JMA rolling snowfall at ${minCompareStations}–${maxCompareStations} distinct snow stations at a common hour. Resolve station_ids with element="snow_depth" using search_stations or find_nearby_stations. If both places resolve to the same ID, use get_latest_observations once.`,
        selectedSnowfall,
        'Cite each station, value (cm), quality, common observedAt in JST and url. missingStationIds lists IDs outside the active snow network. A returned station can have a null reading.',
      ].join(' '),
      inputSchema: z.object({
        station_ids: z
          .array(stationId)
          .min(minCompareStations)
          .max(maxCompareStations)
          .refine((ids) => new Set(ids).size === ids.length, 'Use distinct station numbers.')
          .describe('Distinct IDs of active stations that measure snow depth.'),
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
      description: [
        'Get minimum, maximum and mean hourly snow depth (cm) at one snow station. For a 24-hour average, set hours=24. Use get_snowfall_totals for a snowfall total between chosen times.',
        'Read snowDepth.min, max and mean. Only numeric depths with CSV quality 8 or 5 qualify. Cite start and end in JST, validCount/expectedCount, coverage and url. Flag quasiNormalCount when positive. lastValidObservedAt is the time of the last usable depth. A null mean means no usable hours.',
      ].join(' '),
      inputSchema: z.object({
        station_id: stationId,
        hours: z.int().min(1).max(historyLimitHours).default(defaultStatisticsHours),
        lang: language,
      }),
      outputSchema: z.object({
        station,
        hours: z.int(),
        start: jstTime.describe('First hour included. For the same hours, pass the hour before as from_jst.'),
        end: jstTime.describe('Last hour included.'),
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
      description: [
        'Find stations meeting all supplied bounds on elevation (m), depth (cm) and rolling snowfall (cm), inclusive. For the deepest snow at or above 1,000 m, set min_elevation=1000, sort="snow_depth", limit=1. For fresh snowfall use sort="snowfall" and period_hours. Each filtered or sorted metric needs a usable reading.',
        selectedSnowfall,
        `Read depth from rows[].observation.snowDepth.value. Cite quality, common observedAt in JST and url. An empty result means no qualifying stations. The reference hour must be within the last ${comparisonWindowHours} hours. A positive snowfall total shows snow fell sometime during the period.`,
      ].join(' '),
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

  const humidityNote =
    'Powdercrawl calculates relative humidity (%) over liquid water from temperature and reported dew point (°C) at the same level in one report. Missing or out-of-range inputs yield null. Input precision or rounding can give values above 100%, which alone do not establish supersaturation.';
  registerTool(
    'get_upper_air_observations',
    {
      title: 'Compare upper-air observations in Japan',
      description: [
        'Read JMA radiosonde observations at one referenceAt across Japan, distributed via WIS 2.0 Core. Defaults to the latest sounding with a published report in seven days. Compare latestScheduledAt and receivedStations with expectedStations.',
        humidityNote,
        'Cite the station URL, referenceAt, pressure level and source. Actual levelAt varies by station. Pressure levels are not fixed elevations or slope temperatures. Never fill gaps from another time or site.',
      ].join(' '),
      inputSchema: z.object({
        reference_at: z.iso
          .datetime({ offset: true })
          .optional()
          .describe(
            'Scheduled time at 09:00 or 21:00 JST in the last seven days with its offset, such as a returned referenceAt.',
          ),
        pressure_hpa: upperAirPressure.optional(),
        lang: language,
      }),
      outputSchema: upperAirSnapshot,
    },
    (data, args) => data.upperAirObservations(args.reference_at, args.pressure_hpa),
  );
  registerTool(
    'get_upper_air_history',
    {
      title: 'Get upper-air history at one WMO station',
      description: [
        'Read twice-daily JMA radiosonde reports via WIS 2.0 Core. Get wmo_station_id from get_upper_air_observations. Cite the station URL, referenceAt, pressure level and source.',
        humidityNote,
        'IUKC is an interim report and IUSC covers the completed sounding. Reports may be corrected. Distinguish not_received, unavailable and before_start from absent levels and individual missing readings.',
      ].join(' '),
      inputSchema: z.object({
        wmo_station_id: wmoStationId,
        days: z.int().min(1).max(upperAirHistoryDays).default(upperAirHistoryDays),
        pressure_hpa: upperAirPressure.optional(),
        lang: language,
      }),
      outputSchema: upperAirHistory,
    },
    (data, args) => data.upperAirHistory(args.wmo_station_id, args.days, args.pressure_hpa),
  );
}
