import { areaByInput, areaOutline, areaSuggestions, broadArea } from '../stations/regions.ts';

export const maxStationQueryLength = 100;
export const maxRegionLength = 100;

export function normalizeStationQuery(input: string): string | null {
  const text = input.normalize('NFKC').trim();
  return text.length <= maxStationQueryLength ? text : null;
}

/** Rejects an argument with a message that quotes it for the client. Logs record only the summary. */
export class RequestInputError extends RangeError {
  readonly summary: string;
  constructor(message: string, summary: string) {
    super(message);
    this.summary = summary;
  }
}

const nationwide = { id: undefined, ja: '全国', en: 'Japan' };

export function resolveRegionFilter(region?: string | null) {
  if (region == null) return nationwide;
  if (region.length > maxRegionLength) return undefined;
  const text = region.normalize('NFKC').trim();
  return /^(全国|日本|japan|all)$/i.test(text) ? nationwide : areaByInput(text);
}

/** Explains an unresolved region argument with the closest areas and every accepted slug. */
export function unknownRegionMessage(region: string) {
  const input = region.slice(0, maxRegionLength);
  const parts = [`Unknown region ${JSON.stringify(input)}.`];
  const broad = broadArea(input);
  if (broad) {
    parts.push(
      `${broad.en} (${broad.ja}) is not an area. Pass one of its prefectures (${broad.prefectureIds.join(', ')}) or a region that contains them (${broad.regionIds.join(', ')}).`,
    );
  }
  // The sentence above already names the areas of a multi-prefecture name.
  const named = new Set([...(broad?.prefectureIds ?? []), ...(broad?.regionIds ?? [])]);
  const suggestions = areaSuggestions(input).filter((area) => !named.has(area.id));
  if (suggestions.length) {
    parts.push(`Did you mean ${suggestions.map((area) => `${area.id} (${area.ja})`).join(', ')}?`);
  }
  parts.push(
    `Regions and their prefectures: ${areaOutline()}.`,
    'Japanese names such as 新潟県 or 新潟, English names and kana readings also work.',
    'Call list_regions for every value, or omit region for all Japan.',
  );
  return parts.join(' ');
}
