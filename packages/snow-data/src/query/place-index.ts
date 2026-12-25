import { areaByName, type Language } from '../stations/regions.ts';
import { placePageSize } from './defaults.ts';
import index from './place-index.json' with { type: 'json' };
import type { NearbySnowOptions, Place, PlaceKind } from './places.ts';

type Position = [latitude: number, longitude: number, elevation: number | null];
type Detail = [
  name: string,
  prefectures: string[],
  area: string,
  origin: 'summit' | 'representative' | 'verified' | 'estimated',
  primary: Position,
  base?: Position,
];

const idPrefixes: Record<PlaceKind, string> = { mountain: 'mountain-', ski_resort: 'ski-' };

function match(
  names: string[],
  query: string,
  offset: number,
  accepts: (index: number) => boolean,
  preferResort?: (index: number) => boolean,
  includeCandidate?: (index: number) => boolean,
) {
  // Keep ambiguous names ambiguous even when only one match can be displayed.
  function candidates(matches: number[]) {
    const visible = includeCandidate ? matches.filter(includeCandidate) : matches;
    return { selected: undefined, candidates: visible.slice(offset, offset + placePageSize), total: visible.length };
  }
  const official: number[] = [];
  const alternate: number[] = [];
  const partial: number[] = [];
  for (let i = 0; i < names.length; i++) {
    const key = names[i];
    if (!key.includes(query) || !accepts(i)) continue;
    if (key === query || key.startsWith(query + '\t')) official.push(i);
    else if (key.endsWith('\t' + query) || key.includes('\t' + query + '\t')) alternate.push(i);
    else partial.push(i);
  }
  // A slope request can name a mountain that forms only part of a resort's name.
  if (preferResort && official.length && !official.some(preferResort)) {
    const resorts = [...alternate, ...partial].filter(preferResort);
    if (resorts.length) return candidates(resorts);
  }
  if (official.length === 1 && !alternate.length) return { selected: official[0], candidates: [], total: 0 };
  return candidates([...official, ...alternate, ...partial]);
}

function describe(id: string, detail: Detail, lang: Language, point?: 'upper' | 'base'): Place {
  const [name, regions, area, origin, primary, base] = detail;
  const [latitude, longitude, elevation] = point === 'base' && base ? base : primary;
  const prefectures = regions.map((id) => areaByName(id)![lang]);
  const location =
    lang === 'ja'
      ? prefectures.join('・') + (base ? area : area && ' ' + area.replaceAll('|', '・'))
      : [...(area ? area.split('|') : []), ...prefectures].join(', ');
  return {
    id,
    kind: base ? 'ski_resort' : 'mountain',
    name,
    location,
    latitude,
    longitude,
    elevation,
    point: origin === 'summit' || origin === 'representative' ? origin : (point ?? 'upper'),
    estimated: origin === 'estimated' || origin === 'representative',
  };
}

// Bundle three string literals so the first search doesn't have to compile a large
// dynamic import. Split each column only on first use and decode just the chosen rows.
export function openPlaceIndex(data: typeof index) {
  let ids: string[] | undefined;
  let names: string[] | undefined;
  let details: string[] | undefined;
  function ofKind(kind: PlaceKind) {
    const column = (ids ??= data.ids.split('\n'));
    return (i: number) => column[i].startsWith(idPrefixes[kind]);
  }
  function indexForId(placeId: string) {
    ids ??= data.ids.split('\n');
    const selected = ids.indexOf(placeId);
    if (selected === -1) throw new RangeError('Unknown place_id. Search by name to find a current place ID.');
    return selected;
  }
  return {
    indexForId,
    lookup(
      query: string,
      placeId: string | undefined,
      offset: number,
      { kind, point }: Pick<NearbySnowOptions, 'kind' | 'point'> = {},
      includeCandidate?: (id: string, kind: PlaceKind) => boolean,
    ) {
      if (placeId === undefined) {
        names ??= data.names.split('\n');
        const accepts = kind ? ofKind(kind) : () => true;
        const preferResort = point && !kind ? ofKind('ski_resort') : undefined;
        if (!includeCandidate) return match(names, query, offset, accepts, preferResort);
        const isResort = ofKind('ski_resort');
        return match(names, query, offset, accepts, preferResort, (i) =>
          includeCandidate(ids![i], isResort(i) ? 'ski_resort' : 'mountain'),
        );
      }
      return { selected: indexForId(placeId), candidates: [], total: 0 };
    },
    placeAt(i: number, lang: Language, point?: 'upper' | 'base') {
      ids ??= data.ids.split('\n');
      details ??= data.details.split('\n');
      return describe(ids[i], JSON.parse(details[i]), lang, point);
    },
  };
}

export const { indexForId, lookup, placeAt } = openPlaceIndex(index);
