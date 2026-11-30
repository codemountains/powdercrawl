import type { MetricState } from '../jma/csv.ts';
import { expectedSeasonDate, seasonSourceUrl } from '../jma/season.ts';
import { DAY } from '../jma/source.ts';
import type { Freshness } from './query.ts';

export const seasonSnowfallSql = `SELECT p.end_date,p.raw_key,p.fetched_at,p.published_at,
  r.start_date,r.snowfall,r.quality,r.state FROM season_publication p
  LEFT JOIN season_readings r ON r.station_id=?1 WHERE p.id=1`;

export interface SeasonSnowfallRow {
  end_date: string; raw_key: string | null; fetched_at: number; published_at: number;
  start_date: string | null; snowfall: number | null; quality: number | null; state: MetricState | null;
}

export interface SeasonSnowfall {
  startDate: string | null; endDate: string;
  value: number | null; unit: 'cm'; quality: number | null; state: MetricState; freshness: Freshness;
  sourceUrl: string | null; fetchedAt: string; publishedAt: string;
}

export function seasonSnowfall(row: SeasonSnowfallRow | undefined, now: number): SeasonSnowfall | null {
  if (!row) return null;
  const expected = expectedSeasonDate(now);
  const expectedYear = Number(expected.slice(0, 4));
  const seasonStart = (Number(expected.slice(5, 7)) < 11 ? expectedYear - 1 : expectedYear) + '-11-01';
  if (row.end_date < seasonStart || row.end_date > expected) return null;
  const state = row.raw_key === null ? 'out_of_season' : row.state ?? 'missing';
  let freshness: Freshness;
  if (state === 'missing' || state === 'not_observed' || state === 'out_of_season') freshness = state;
  else if (row.end_date === expected) freshness = 'fresh';
  else if (Date.parse(expected) - Date.parse(row.end_date) === DAY) freshness = 'delayed';
  else freshness = 'stale';
  return {
    startDate: row.start_date, endDate: row.end_date, value: row.snowfall, unit: 'cm',
    quality: row.quality, state, freshness, sourceUrl: row.raw_key ? seasonSourceUrl(row.end_date) : null,
    fetchedAt: new Date(row.fetched_at).toISOString(), publishedAt: new Date(row.published_at).toISOString(),
  };
}
