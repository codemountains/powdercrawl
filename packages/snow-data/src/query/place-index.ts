import { areaByName, type Language } from '../stations/regions.ts';
import { placePageSize } from './defaults.ts';
import index from './place-index.json' with { type: 'json' };
import type { SnowPlace } from './places.ts';

// This module is loaded only for destination queries. The build has already folded
// all spellings and aligned the three columns in the same stable ID order.
const ids = index.ids.split('\n');
const names = index.names.split('\n');
const details = index.details.split('\n');

type Position = [latitude: number, longitude: number, elevation: number | null];
type Detail = [
  name: string,
  prefectures: string[],
  area: string,
  origin: 'summit' | 'representative' | 'verified' | 'estimated',
  primary: Position,
  base?: Position,
];

function match(query: string, offset: number) {
  const official: number[] = [];
  const alternate: number[] = [];
  const partial: number[] = [];
  for (let i = 0; i < names.length; i++) {
    const key = names[i];
    if (!key.includes(query)) continue;
    if (key === query || key.startsWith(query + '\t')) official.push(i);
    else if (key.endsWith('\t' + query) || key.includes('\t' + query + '\t')) alternate.push(i);
    else partial.push(i);
  }
  if (official.length === 1) return { selected: official[0], candidates: [], total: 0 };
  const matches = [...official, ...alternate, ...partial];
  return { selected: undefined, candidates: matches.slice(offset, offset + placePageSize), total: matches.length };
}

export function lookup(query: string, placeId: string | undefined, offset: number) {
  if (placeId === undefined) return match(query, offset);
  const selected = ids.indexOf(placeId);
  if (selected === -1) throw new RangeError('Unknown place_id. Search by name to find a current place ID.');
  return { selected, candidates: [], total: 0 };
}

export function placeAt(i: number, lang: Language, point?: 'upper' | 'base'): Omit<SnowPlace, 'url'> {
  const [name, regions, area, origin, primary, base]: Detail = JSON.parse(details[i]);
  const [latitude, longitude, elevation] = point === 'base' && base ? base : primary;
  const prefectures = regions.map((id) => areaByName(id)![lang]);
  const location =
    lang === 'ja'
      ? prefectures.join('・') + (base ? area : area && ' ' + area.replaceAll('|', '・'))
      : [...(area ? area.split('|') : []), ...prefectures].join(', ');
  return {
    id: ids[i],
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
