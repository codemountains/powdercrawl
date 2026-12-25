import type { StationRecord } from '../stations/master.ts';
import { type Language, multiPrefectureArea } from '../stations/regions.ts';
import { RequestInputError, resolveRegionFilter, unknownRegionMessage } from './filters.ts';
import type { Station } from './readings.ts';

/** What a read runs on: the request's session, or the primary itself. */
export type QueryDatabase = Pick<D1DatabaseSession, 'prepare' | 'batch'>;

export interface QueryContext {
  readonly base: string;
  readonly lang: Language;
  readonly now: number;
  read<T>(operation: string, sql: string, params?: unknown[]): Promise<T[]>;
  /** Builds the statements again for each database the batch is sent to. */
  batch<T = unknown>(
    operation: string,
    statements: (db: QueryDatabase) => D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
  station(row: StationRecord): Station;
}

export const reference = `WITH ref AS (SELECT MAX(observed_at) AS hour FROM observations
  WHERE observed_at > ?1 AND observed_at <= ?2)`;
export const latestSnowfallHour =
  '(SELECT max(observed_at) FROM hourly_snowfall_ingests WHERE observed_at > ?1 AND observed_at <= ?2 AND digest IS NOT NULL)';
export const historySpan = `span AS (SELECT max(?3, coalesce(${latestSnowfallHour}, ?3),
  coalesce((SELECT max(observed_at) FROM observations WHERE observed_at<=?2), ?3)) AS end_hour)`;

export function integer(value: number, min: number, max: number, field: string) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${field}`);
  return value;
}
export function areaId(region?: string) {
  const area = resolveRegionFilter(region);
  if (!area) throw new RequestInputError(unknownRegionMessage(region ?? ''), 'Unknown region');
  return area.id;
}
export function areaFilter(regionId: string | undefined, param: number) {
  if (!regionId) return { sql: '', params: [] };
  const area = multiPrefectureArea(regionId);
  if (area) {
    const placeholders = area.prefectureIds.map((_, index) => '?' + (param + index));
    return { sql: ` AND s.prefecture_id IN (${placeholders.join(',')})`, params: area.prefectureIds };
  }
  return { sql: ` AND (s.region_id=?${param} OR s.prefecture_id=?${param})`, params: [regionId] };
}
