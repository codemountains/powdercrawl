import {
  defaultResultLimit,
  maxResultLimit,
  precipitationHours,
  snowDepthChangeHours,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { maxRegionLength, maxStationQueryLength, normalizeStationQuery } from '@powdercrawl/snow-data/query/filters';
import { z } from 'zod';

export const language = z.enum(['ja', 'en']).optional().describe('Language for citation URLs (default ja)');
export const stationId = z
  .string()
  .regex(/^\d{5}$/)
  .describe('JMA station number from search_stations');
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
  .describe(queryLength);
export const limit = z.int().min(1).max(maxResultLimit).default(defaultResultLimit);
export const snowfallPeriod = z.literal(snowfallHours).describe('Number of hours in the JMA rolling snowfall total.');
export const citation = { url: z.url(), source: z.url() };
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
