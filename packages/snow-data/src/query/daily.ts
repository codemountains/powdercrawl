import { DAY, JST, dailySourceUrl, sourceUrl } from '../jma/source.ts';
import type { Metric, MetricState } from './query.ts';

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

export function dailyObservation(row: DailyRow | undefined, day: number, lastCompleted: number) {
  const end = day + DAY;
  function metric(kind: 'mxsnc' | 'sndall', value: number | null, quality: number | null, state: MetricState): Metric {
    const ageDays = (lastCompleted - day) / DAY;
    const freshness = state === 'observed' || state === 'no_phenomenon'
      ? (ageDays === 0 ? 'fresh' : ageDays === 1 ? 'delayed' : 'stale')
      : state;
    let url = null;
    if (row && state !== 'out_of_season') {
      url = row.source_kind === 'hourly' ? sourceUrl(kind, end) : dailySourceUrl(kind, day);
    }
    return { value, unit: 'cm', quality, state, freshness, sourceUrl: url };
  }
  return {
    date: jstDate(day), observedAt: new Date(end).toISOString(),
    fetchedAt: row ? new Date(row.fetched_at).toISOString() : null,
    publishedAt: row ? new Date(row.published_at).toISOString() : null,
    snowDepthMax: metric('mxsnc', row?.snow_depth_max ?? null, row?.snow_depth_max_quality ?? null, row?.snow_depth_max_status ?? 'missing'),
    snowfall24hMax: metric('sndall', row?.snowfall_24h_max ?? null, row?.snowfall_24h_max_quality ?? null, row?.snowfall_24h_max_status ?? 'missing'),
  };
}
