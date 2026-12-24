import {
  defaultResultLimit,
  maxResultLimit,
  precipitationHours,
  snowDepthChangeHours,
  snowfallHours,
  upperAirPressures,
} from '@powdercrawl/snow-data/query';
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from '@powdercrawl/snow-data/query/filters';
import { jstHourInput } from '@powdercrawl/snow-data/query/hourly-time';
import { multiPrefectureAreaIds, regionIds } from '@powdercrawl/snow-data/stations/regions';
import * as z from 'zod';

export const language = z
  .enum(['ja', 'en'])
  .optional()
  .describe('Use en for English labels and citation pages or ja for Japanese (default).');
export const stationId = z
  .string()
  .regex(/^\d{5}$/)
  .describe('Five-digit JMA station ID from search_stations or find_nearby_stations.');
export const element = z
  .enum(['snow_depth', 'precipitation', 'temperature', 'wind'])
  .optional()
  .describe('Only stations equipped for this element. Omit for all stations.');
export const region = z
  .string()
  .min(1)
  .max(maxRegionLength)
  .optional()
  .describe(
    [
      `Region (${regionIds.join(', ')}), prefecture (e.g. niigata) or multi-prefecture area (${multiPrefectureAreaIds.join(', ')}).`,
      'Japanese names with or without 県, 府, 都 or 地方 (新潟県, 新潟, 中部), English names and kana readings also work, ignoring case and full-width characters.',
      'Call list_regions for slugs and membership. The result URL identifies the selected area. Omit for all Japan.',
    ].join(' '),
  );
const queryLength = `Up to ${maxStationQueryLength} UTF-16 code units after NFKC normalization and trimming.`;
export const stationQuery = z
  .string()
  .refine((input) => normalizeStationQuery(input) !== null, queryLength)
  .describe(`Station name, number or Japanese address. ${queryLength}`);
export const placeQuery = z
  .string()
  .refine((input) => !!normalizeStationQuery(input), `Enter a mountain or ski resort name. ${queryLength}`)
  .describe(
    `Registered mountain or ski resort name. Mountain readings, aliases and romanizations also match. ${queryLength}`,
  );
export const placeId = z
  .string()
  .regex(/^(mountain|ski)-\d{6}$/)
  .describe('Powdercrawl place ID returned by get_nearby_snow.');
export const placeCredits = z
  .object({ mountain: z.url(), ski_resort: z.url(), license: z.url() })
  .describe('Powdercrawl place data credits by kind and CC BY 4.0 license.');
export const snowPlace = z.object({
  id: placeId,
  kind: z.enum(['mountain', 'ski_resort']),
  name: z.string(),
  location: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number().nullable().describe('Elevation of the search point in metres.'),
  point: z.enum(['summit', 'representative', 'upper', 'base']),
  estimated: z.boolean().describe('Whether the search point is estimated.'),
  url: z.url().describe('Open this place with the current search settings.'),
});
export const limit = z.int().min(1).max(maxResultLimit).default(defaultResultLimit);
export const jstHour = z.string().regex(jstHourInput);
export const snowfallPeriod = z.literal(snowfallHours).describe('Number of hours in the JMA rolling snowfall total.');
export const citation = {
  url: z.url().describe('Cite this Powdercrawl page for the result.'),
  source: z.url().describe('JMA source. Individual readings may also provide a sourceUrl.'),
};
const sensorSite = z.object({
  address: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
});
export const station = z.object({
  sensorSites: z.object({ temperature: sensorSite.optional(), wind: sensorSite.optional() }).optional(),
  id: stationId,
  elements: z.array(z.string()),
  name: z.string(),
  nameEn: z.string(),
  kana: z.string(),
  prefecture: z.string(),
  prefectureId: z.string(),
  region: z.string(),
  regionId: z.string().describe('The station’s region in the eight-region directory.'),
  address: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
  url: z.url(),
});
export const metric = z.object({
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
/**
 * Every returned time is JST with its offset, so it reads as Japan time without conversion. The SDK
 * checks each result against this pattern, so a time in another format fails the call.
 */
const jstTimeFormat = 'JST with offset, e.g. 2026-12-18T21:00:00+09:00';
export const jstTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/)
  .meta({ format: 'date-time', description: jstTimeFormat });
export const time = jstTime.nullable().describe(jstTimeFormat + ', when available');

export const wmoStationId = z
  .string()
  .regex(/^\d{5}$/)
  .describe('WMO station number from get_upper_air_observations.');
export const upperAirPressure = z.literal(upperAirPressures).describe('Standard pressure level in hPa.');
const upperAirStation = z.object({
  wmoStationId,
  name: z.string(),
  latitude: z.number().describe('Latitude of the launch site.'),
  longitude: z.number().describe('Longitude of the launch site.'),
  url: z.url(),
});
const upperAirObservation = z.object({
  referenceAt: jstTime.describe('Scheduled sounding time, 09:00 or 21:00 JST.'),
  status: z.enum(['received', 'not_received', 'unavailable', 'before_start']),
  launchAt: time,
  levels: z.array(
    z.object({
      pressureHpa: upperAirPressure,
      status: z.enum(['reported', 'level_absent', 'missing']).describe('missing means at least one reading is null.'),
      levelAt: time,
      temperatureC: z.number().nullable(),
      dewPointC: z
        .number()
        .nullable()
        .describe('Reported dew point in °C. Null for a missing reading or absent level.'),
      relativeHumidityPercent: z
        .number()
        .nullable()
        .describe(
          'Powdercrawl relative humidity over liquid water (%). Null if either input is missing or outside 123 K < T < 332 K.',
        ),
      geopotentialHeightGpm: z.number().nullable(),
      windDirectionDeg: z.number().nullable(),
      windSpeedMs: z.number().nullable(),
    }),
  ),
  source: z
    .object({
      bulletin: z.string(),
      bbb: z.string(),
      updateSequence: z.int(),
      cacheModifiedAt: jstTime,
      fetchedAt: jstTime,
      publishedAt: jstTime,
      sha256: z.string(),
      objectUrl: z.url().describe('Temporary WIS 2.0 object. Cite the Powdercrawl station URL.'),
    })
    .nullable(),
});
const upperAirSource = z.object({
  producer: z.string(),
  network: z.string(),
  policy: z.literal('core'),
  processing: z.string(),
});
export const upperAirSnapshot = z.object({
  referenceAt: jstTime,
  latestScheduledAt: jstTime,
  expectedStations: z.int(),
  receivedStations: z.int(),
  stations: z.array(upperAirStation.extend(upperAirObservation.shape)),
  source: upperAirSource,
  url: z.url().describe('Rolling national view. Cite stations[].url for the selected sounding.'),
});
export const upperAirHistory = z.object({
  station: upperAirStation,
  observations: z.array(upperAirObservation),
  source: upperAirSource,
  url: z.url(),
});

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
      relativeHumidity: weatherReading.extend({ unit: z.literal('%') }).optional(),
      sunshineDuration: weatherReading
        .extend({ unit: z.literal('h') })
        .optional()
        .describe(
          'Hours of sunshine in the hour ending at weather.observedAt. JMA uses sunshine recorders at observatories and special automated stations, and satellite-based estimates at other regional stations.',
        ),
      presentWeather: weatherReading
        .extend({
          value: z.int().nullable(),
          unit: z.literal('code'),
          label: z.string().nullable().describe('Label for the JMA weather code in the requested language.'),
        })
        .optional()
        .describe('Weather from automatic observation at weather stations.'),
      visibility: weatherReading
        .extend({ unit: z.literal('m') })
        .optional()
        .describe('Horizontal visibility at weather stations.'),
    })
    .optional()
    .describe(
      'Hourly AMeDAS readings at weather.observedAt: temperature (°C), 10-minute mean wind (m/s, direction from) and, where the station reports them, relative humidity (%), sunshine, weather and visibility. AMeDAS quality 1 is quasi-normal and 4 indicates insufficient data.',
    ),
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
    .optional()
    .describe(
      'Temperature highs/lows, maximum 10-minute mean wind and peak gust for reportingDate through asOf. Midnight closes the previous JST day. Cite occurredAt and wind direction when available. Check each value, time and direction separately for CSV quality 5 (quasi-normal) or 4 (insufficient data).',
    ),
};
export const weatherObservation = z.object({ observedAt: time, fetchedAt: time, publishedAt: time, ...weatherFields });
export const observation = z.object({
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  snowDepth: metric,
  snowfall24h: metric,
});
const precipitationMetric = metric.extend({ unit: z.literal('mm') });
const precipitationPeriod = precipitationMetric.extend({ hours: z.literal(precipitationHours) });
export const precipitationObservation = weatherObservation.extend({
  precipitationPeriods: z.array(precipitationPeriod),
  precipitationDate: z.iso
    .date()
    .nullable()
    .describe('JST date of precipitationToday. A midnight observation closes the previous day.'),
  precipitationToday: precipitationMetric.describe('Precipitation since the start of this JST reporting day, in mm.'),
});
export const snowfallRow = z.object({ station, observation, snowfall: metric });
export const hourlySnowfall = metric
  .extend({
    observedAt: time.describe('End of the one-hour snowfall period. Cite this time for snowfall1h.'),
    fetchedAt: time,
    publishedAt: time.describe('Publication timestamp for this station’s snowfall row. Null for an unpublished hour.'),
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
  );
export const stationObservation = observation.extend({ snowfall1h: hourlySnowfall });
export const selectedHourlyRow = z
  .object({
    observedAt: time.describe('End of the hour. Every element in the row is for the hour ending here.'),
    snowfall1h: hourlySnowfall.optional(),
    precipitation1h: precipitationPeriod
      .optional()
      .describe('The 1-hour entry of precipitationPeriods: precipitation in mm over the hour ending at observedAt.'),
    weather: weatherObservation.shape.weather,
  })
  .describe('Hourly row with only the requested elements.');
const date = z.iso.date().describe('Calendar date in Japan (JST)');
export const availableBound = z.union([jstTime, date]).nullable();
export const dailyRain = z.object({
  date,
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  precipitationTotal: precipitationMetric.extend({ fetchedAt: time, publishedAt: time }),
});
export const dailyObservation = dailyRain.extend({
  date,
  observedAt: time,
  fetchedAt: time,
  publishedAt: time,
  snowDepthMax: metric,
  snowfall24hMax: metric.describe('Highest rolling 24-hour snowfall recorded during this JST day (cm).'),
});
export const seasonSnowfall = metric
  .extend({
    startDate: date.nullable(),
    endDate: date,
    fetchedAt: jstTime,
    publishedAt: jstTime,
  })
  .nullable()
  .describe('JMA season snowfall total in cm through endDate, inclusive. Null before collection.');
const depthEndpoint = z.object({ observedAt: time, snowDepth: metric });
export const depthChange = z.object({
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
