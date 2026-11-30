import { areaByName } from '../stations/regions.ts';

export const maxStationQueryLength = 100;
export const maxRegionLength = 100;

export function normalizeStationQuery(input: string): string | null {
  const text = input.normalize('NFKC').trim();
  return text.length <= maxStationQueryLength ? text : null;
}

const nationwide = { id: undefined, ja: '全国', en: 'Japan' };

export function resolveRegionFilter(region?: string | null) {
  if (region == null) return nationwide;
  if (region.length > maxRegionLength) return undefined;
  const text = region.normalize('NFKC').trim();
  return /^(全国|日本|japan|all)$/i.test(text) ? nationwide : areaByName(text);
}
