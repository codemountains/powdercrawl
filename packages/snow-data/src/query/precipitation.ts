import { snowfallHours } from '../jma/snowfall-periods.ts';
import { dailySourceUrl, JST, sourceUrl } from '../jma/source.ts';
import { type Metric, stamp } from './readings.ts';

export type PrecipitationMetric = Omit<Metric, 'unit'> & { unit: 'mm' };
export const precipitationHours = [1, ...snowfallHours] as const;

export interface PrecipitationRow {
  cells: string | null;
  fetched_at: number;
  published_at: number;
}

function reading(cells: (number | null)[], offset: number, url: string | null): PrecipitationMetric {
  const value = cells[offset] ?? null;
  const quality = cells[offset + 1] ?? null;
  const state = quality === 0 ? 'not_observed' : value === null ? 'missing' : 'observed';
  return { value, quality, state, unit: 'mm', sourceUrl: url };
}

export function hourlyPrecipitation(json: string | null | undefined, hour: number | null) {
  const cells = json ? JSON.parse(json) : [];
  const url = json && hour !== null ? sourceUrl('preall', hour) : null;
  return {
    precipitationPeriods: precipitationHours.map((hours, i) => ({ hours, ...reading(cells, i * 2, url) })),
    // JMA reports midnight as 24:00 on the day just completed.
    precipitationDate: hour === null ? null : new Date(hour + JST - 1).toISOString().slice(0, 10),
    precipitationToday: reading(cells, precipitationHours.length * 2, url),
  };
}

export function dailyPrecipitation(row: PrecipitationRow | undefined, day: number) {
  return {
    ...reading(row?.cells ? JSON.parse(row.cells) : [], 0, row?.cells ? dailySourceUrl('predaily', day) : null),
    fetchedAt: stamp(row?.fetched_at),
    publishedAt: stamp(row?.published_at),
  };
}
