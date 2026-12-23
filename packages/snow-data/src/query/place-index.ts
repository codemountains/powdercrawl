import { areaByName, type Language } from '../stations/regions.ts';
import { placePageSize } from './defaults.ts';
import index from './place-index.json' with { type: 'json' };
import type { PlaceKind, SnowPlace } from './places.ts';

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

function match(names: string[], query: string, offset: number, accepts: (index: number) => boolean) {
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
  if (official.length === 1) return { selected: official[0], candidates: [], total: 0 };
  const matches = [...official, ...alternate, ...partial];
  return { selected: undefined, candidates: matches.slice(offset, offset + placePageSize), total: matches.length };
}

function describe(id: string, detail: Detail, lang: Language, point?: 'upper' | 'base'): Omit<SnowPlace, 'url'> {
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
  return {
    lookup(query: string, placeId: string | undefined, offset: number, kind?: PlaceKind) {
      if (placeId === undefined) {
        names ??= data.names.split('\n');
        if (!kind) return match(names, query, offset, () => true);
        const kindIds = (ids ??= data.ids.split('\n'));
        return match(names, query, offset, (i) => kindIds[i].startsWith(idPrefixes[kind]));
      }
      ids ??= data.ids.split('\n');
      const selected = ids.indexOf(placeId);
      if (selected === -1) throw new RangeError('Unknown place_id. Search by name to find a current place ID.');
      return { selected, candidates: [], total: 0 };
    },
    placeAt(i: number, lang: Language, point?: 'upper' | 'base') {
      ids ??= data.ids.split('\n');
      details ??= data.details.split('\n');
      return describe(ids[i], JSON.parse(details[i]), lang, point);
    },
  };
}

export const { lookup, placeAt } = openPlaceIndex(index);
