import {
  defaultResultLimit,
  maxResultLimit,
  precipitationHours,
  snowDepthChangeHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from '@powdercrawl/snow-data/query/filters';
import { z } from 'zod';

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
  .describe('Region or prefecture name or slug. Omit for all Japan.');
const queryLength = `Up to ${maxStationQueryLength} UTF-16 code units after NFKC normalization and trimming.`;
export const stationQuery = z
  .string()
  .refine((input) => normalizeStationQuery(input) !== null, queryLength)
  .describe(`Station name, number or Japanese address. ${queryLength}`);
export const limit = z.int().min(1).max(maxResultLimit).default(defaultResultLimit);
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
  regionId: z.string(),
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
export const time = z.string().nullable().describe('ISO 8601 timestamp with timezone, when available');
const historicalReading = z.object({
  value: z.number().nullable(),
  observedAt: time.describe(
    'Observation time of this numeric reading. Null when no value is available. In hourly history, use the row time to locate gaps.',
  ),
  state: z
    .enum(['observed', 'missing', 'not_observed', 'pending', 'not_collected'])
    .describe(
      'pending means the hourly CSV for that JST reporting date is collected by 05:50 JST on the next date. not_collected means the hourly CSV has not been ingested after that time. not_observed means JMA did not observe the element at that hour. missing means the CSV has no numeric value.',
    ),
  quality: z
    .int()
    .nullable()
    .describe('JMA CSV quality codes include 8 normal, 5 quasi-normal, 4 insufficient and 2 doubtful.'),
  homogeneity: z.int().nullable().describe('Homogeneity number from the JMA CSV.'),
});
const historicalWeather = z
  .object({
    qualitySystem: z.literal('jma_csv'),
    sourceUrl: z.url(),
    weather: historicalReading.extend({
      unit: z.literal('code'),
      label: z.string().nullable().describe('Weather label for the JMA code in the requested language, when known.'),
    }),
    relativeHumidity: historicalReading.extend({ unit: z.literal('%') }),
    sunshineDuration: historicalReading
      .extend({
        unit: z.literal('h'),
        noPhenomenon: z
          .literal([0, 1])
          .nullable()
          .optional()
          .describe('Original occurrence flag where supplied by JMA.'),
      })
      .describe(
        'Hours of sunshine in the hour ending at observedAt. JMA uses sunshine recorders at observatories and special automated stations, and satellite-based estimates at other regional stations. A reported 0 is distinct from null.',
      ),
  })
  .describe(
    'Hourly observations from the JMA historical CSV for completed JST reporting days at snow stations. Each metric has its own observation time and quality.',
  );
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
    .optional()
    .describe(
      'Hourly temperature (°C) and 10-minute mean wind (m/s, direction from) ending at weather.observedAt. AMeDAS quality 1 is quasi-normal and 4 indicates insufficient data.',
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
export const precipitationObservation = weatherObservation.extend({
  precipitationPeriods: z.array(precipitationMetric.extend({ hours: z.literal(precipitationHours) })),
  precipitationDate: z.iso
    .date()
    .nullable()
    .describe('JST date of precipitationToday. A midnight observation closes the previous day.'),
  precipitationToday: precipitationMetric.describe('Precipitation since the start of this JST reporting day, in mm.'),
});
export const snowfallRow = z.object({ station, observation, snowfall: metric });
export const stationObservation = observation.extend({
  historicalWeather: historicalWeather.optional(),
  snowfall1h: metric
    .extend({
      observedAt: time.describe('End of the one-hour snowfall period. Cite this time for snowfall1h.'),
      fetchedAt: time,
      publishedAt: time.describe(
        'Publication timestamp for this station’s snowfall row. Null for an unpublished hour.',
      ),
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
export const latestHistoricalWeather = historicalWeather.extend({
  latestCollectedReportingDate: date
    .nullable()
    .describe(
      'Newest retained JST reporting date with an hourly CSV collected for this station, including days with missing values. Null if none. A reporting day ends at 00:00 JST the next day.',
    ),
});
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
    fetchedAt: z.string(),
    publishedAt: z.string(),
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
