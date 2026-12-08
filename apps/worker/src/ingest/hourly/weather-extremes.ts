import type { FileRows, ParsedFile } from '@powdercrawl/snow-data/jma/csv';

export const extremeProducts = ['mxtemsadext', 'mntemsadext', 'mxwsp', 'gust'] as const;
type ExtremeProduct = (typeof extremeProducts)[number];
export function isExtremeProduct(kind: string): kind is ExtremeProduct {
  return extremeProducts.some((product) => product === kind);
}

export function weatherExtremeGroups(stations: Set<string>, snow: Set<string>, files: ParsedFile[]) {
  const groups: Record<string, Record<string, Partial<Record<ExtremeProduct, (string | number | null)[]>>>> = {};
  const products = new Map<ExtremeProduct, FileRows>();
  for (const file of files) {
    if (isExtremeProduct(file.kind) && file.rows) products.set(file.kind, file.rows);
  }
  for (const id of stations) {
    if (snow.has(id)) continue; // Snow stations already have all four CSV rows in observations.extras.
    const group = (groups[id.slice(0, 2)] ??= {});
    for (const [kind, rows] of products) {
      const cells = rows.get(id);
      if (cells) (group[id] ??= {})[kind] = cells;
    }
  }
  return JSON.stringify(groups);
}
