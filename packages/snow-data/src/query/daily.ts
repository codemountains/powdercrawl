import type { MetricState } from '../jma/csv.ts';
import { DAY, dailySourceUrl, JST, sourceUrl } from '../jma/source.ts';
import { jstTimestamp } from './hourly-time.ts';
import { csvReading, type Metric } from './readings.ts';

export const dailyHistoryDefaultDays = 7;
export const dailyHistoryLimitDays = 30;

export interface DailyRow {
  day: number | null;
  snow_depth_max: number | null;
  snow_depth_max_quality: number | null;
  snow_depth_max_status: MetricState;
  snowfall_24h_max: number | null;
  snowfall_24h_max_quality: number | null;
  snowfall_24h_max_status: MetricState;
  fetched_at: number;
  published_at: number;
  source_kind: 'daily' | 'hourly';
}

export function jstDate(day: number) {
  return new Date(day + JST).toISOString().slice(0, 10);
}

export function dailyObservation(row: DailyRow | undefined, day: number) {
  const end = day + DAY;
  function metric(kind: 'mxsnc' | 'sndall', value: number | null, quality: number | null, state: MetricState): Metric {
    let url = null;
    if (row && state !== 'out_of_season') {
      url = row.source_kind === 'hourly' ? sourceUrl(kind, end) : dailySourceUrl(kind, day);
    }
    return { ...csvReading(value, quality, state), unit: 'cm', sourceUrl: url };
  }
  return {
    date: jstDate(day),
    observedAt: jstTimestamp(end),
    fetchedAt: row ? jstTimestamp(row.fetched_at) : null,
    publishedAt: row ? jstTimestamp(row.published_at) : null,
    snowDepthMax: metric(
      'mxsnc',
      row?.snow_depth_max ?? null,
      row?.snow_depth_max_quality ?? null,
      row?.snow_depth_max_status ?? 'missing',
    ),
    snowfall24hMax: metric(
      'sndall',
      row?.snowfall_24h_max ?? null,
      row?.snowfall_24h_max_quality ?? null,
      row?.snowfall_24h_max_status ?? 'missing',
    ),
  };
}
