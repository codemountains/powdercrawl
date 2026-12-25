import { type MetricState, validCsv } from '../jma/csv.ts';
import { type HourlySnowfallReading, hourlySnowfallSourceUrl } from '../jma/hourly-snowfall.ts';
import type { SnowfallHours } from '../jma/snowfall-periods.ts';
import { sourceUrl } from '../jma/source.ts';
import type { SensorSites, StationRecord } from '../stations/master.ts';
import { jstTimestamp } from './hourly-time.ts';

export const observedColumns = `o.observed_at,o.fetched_at,o.published_at,o.snow_depth,o.snow_depth_quality,
  o.snow_depth_status,o.snowfall_24h,o.snowfall_24h_quality,o.snowfall_24h_status`;
export const snowfallColumns = `f.value, f.quality, f.state, f.fetched_at AS snowfall_fetched_at, f.published_at AS snowfall_published_at`;

export interface Station {
  id: string;
  elements: string[];
  name: string;
  kana: string;
  nameEn: string;
  address: string;
  latitude: number;
  longitude: number;
  elevation: number;
  sensorSites?: SensorSites;
  regionId: string;
  region: string;
  prefectureId: string;
  prefecture: string;
  url: string;
}
export interface Metric {
  value: number | null;
  quality: number | null;
  unit: 'cm';
  state: MetricState;
  sourceUrl: string | null;
}
export interface Observation {
  observedAt: string | null;
  fetchedAt: string | null;
  publishedAt: string | null;
  snowDepth: Metric;
  snowfall24h: Metric;
}
export type Status = MetricState | null;
export interface ObservedRow {
  observed_at: number | null;
  fetched_at: number | null;
  published_at: number | null;
  snow_depth: number | null;
  snow_depth_quality: number | null;
  snow_depth_status: Status;
  snowfall_24h: number | null;
  snowfall_24h_quality: number | null;
  snowfall_24h_status: Status;
}
export type Joined = StationRecord & ObservedRow & { hour: number | null };
export type LatestRow = Joined & {
  snowfall_cells: string | null;
  rain_cells: string | null;
  rain_fetched_at: number | null;
  rain_published_at: number | null;
};
export type PeriodRow = Joined & { period_value: number | null; period_quality: number | null };
export type SnowfallRow = Omit<HourlySnowfallReading, 'state'> & {
  state: HourlySnowfallReading['state'] | null;
  snowfall_fetched_at: number | null;
  snowfall_published_at: number | null;
};
export const stamp = (epoch: number | null | undefined) => (epoch == null ? null : jstTimestamp(epoch));

type HourlySnowfall = Metric & {
  qualitySystem: 'amedas_aqc';
  observedAt: string | null;
  fetchedAt: string | null;
  publishedAt: string | null;
};

export function hourlySnowfall(row: SnowfallRow | undefined, hour: number | null): HourlySnowfall {
  return {
    value: row?.state === 'observed' ? row.value : null,
    quality: row?.quality ?? null,
    unit: 'cm',
    state: row?.state ?? 'missing',
    qualitySystem: 'amedas_aqc',
    observedAt: stamp(hour),
    fetchedAt: stamp(row?.snowfall_fetched_at),
    publishedAt: stamp(row?.snowfall_published_at),
    sourceUrl: row?.state != null && hour !== null ? hourlySnowfallSourceUrl(hour) : null,
  };
}

// Stored readings retain JMA's original number even when the quality flag rules out reporting it.
export function csvReading(value: number | null, quality: number | null, status?: Status) {
  let state: MetricState = status ?? (quality === 0 ? 'not_observed' : 'observed');
  if (state === 'observed' && (value === null || !validCsv(quality))) state = 'missing';
  return { value: state === 'observed' ? value : null, quality, state };
}

function metric(
  kind: 'snc' | 'sndall',
  value: number | null,
  quality: number | null,
  status: Status,
  hour: number | null,
  hasRow: boolean,
): Metric {
  return {
    ...csvReading(value, quality, status),
    unit: 'cm',
    sourceUrl: hasRow && hour !== null && status !== 'out_of_season' ? sourceUrl(kind, hour) : null,
  };
}

export function hasReading(metric: Metric) {
  return metric.state === 'observed' || metric.state === 'no_phenomenon';
}

export function observation(row: ObservedRow | undefined, hour: number | null): Observation {
  const hasRow = row?.observed_at != null;
  return {
    observedAt: stamp(hour),
    fetchedAt: stamp(row?.fetched_at),
    publishedAt: stamp(row?.published_at),
    snowDepth: metric(
      'snc',
      row?.snow_depth ?? null,
      row?.snow_depth_quality ?? null,
      row?.snow_depth_status ?? null,
      hour,
      hasRow,
    ),
    snowfall24h: metric(
      'sndall',
      row?.snowfall_24h ?? null,
      row?.snowfall_24h_quality ?? null,
      row?.snowfall_24h_status ?? null,
      hour,
      hasRow,
    ),
  };
}

export function periodState(
  row: ObservedRow | undefined,
  hours: SnowfallHours,
  value: number | null,
  quality: number | null,
) {
  if (hours === 24) return row?.snowfall_24h_status ?? 'missing';
  if (row?.snowfall_24h_status === 'out_of_season') return 'out_of_season';
  if (quality === 0) return 'not_observed';
  return value === null ? 'missing' : 'observed';
}

export function officialSnowfall(
  row: ObservedRow | undefined,
  hours: SnowfallHours,
  hour: number | null,
  value: number | null,
  quality: number | null,
) {
  if (hours === 24) {
    value = row?.snowfall_24h ?? null;
    quality = row?.snowfall_24h_quality ?? null;
  }
  const state = periodState(row, hours, value, quality);
  return metric('sndall', value, quality, state, hour, row?.observed_at != null);
}

export function usableValue(value: number | null, status: Status, quality: number | null): value is number {
  return status === 'observed' && (quality === 8 || quality === 5) && value !== null && Number.isFinite(value);
}
