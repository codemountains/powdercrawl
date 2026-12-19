import type { FileRows } from '@powdercrawl/snow-data/jma/csv';

export function precipitationGroups(stations: Set<string>, readings: FileRows, exclude?: Set<string>) {
  const groups: Record<string, Record<string, (string | number | null)[]>> = {};
  for (const id of stations) {
    if (exclude?.has(id)) continue;
    const group = (groups[id.slice(0, 2)] ??= {});
    const cells = readings.get(id);
    if (cells) group[id] = cells;
  }
  return JSON.stringify(groups);
}
