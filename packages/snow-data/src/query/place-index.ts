import { areaByName, type Language } from '../stations/regions.ts';
import { placePageSize } from './defaults.ts';
import index from './place-index.json' with { type: 'json' };
import type { NearbySnowOptions, Place, PlaceKind } from './places.ts';

type Position = [latitude: number, longitude: number, elevation: number | null];
type Detail = [
  name: string,
  area: string,
  origin: 'summit' | 'representative' | 'verified' | 'estimated',
  primary: Position,
  base?: Position,
];

const idPrefixes: Record<PlaceKind, string> = { mountain: 'mountain-', ski_resort: 'ski-' };

export function matchPlaceNames(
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

function locationText(prefectureIds: string[], [, area, , , base]: Detail, lang: Language) {
  const prefectures = prefectureIds.map((id) => areaByName(id)![lang]);
  const areas = area ? area.split('|') : [];
  if (lang === 'en') return [...areas, ...prefectures].join(', ');
  // The area of a resort is its municipality, which follows the prefecture without a space.
  return [prefectures.join('・'), areas.join('・')].filter(Boolean).join(base ? '' : ' ');
}

function describe(
  id: string,
  prefectureIds: string[],
  detail: Detail,
  lang: Language,
  point?: 'upper' | 'base',
): Place {
  const [name, , origin, primary, base] = detail;
  const [latitude, longitude, elevation] = point === 'base' && base ? base : primary;
  return {
    id,
    kind: base ? 'ski_resort' : 'mountain',
    name,
    location: locationText(prefectureIds, detail, lang),
    latitude,
    longitude,
    elevation,
    point: origin === 'summit' || origin === 'representative' ? origin : (point ?? 'upper'),
    estimated: origin === 'estimated' || origin === 'representative',
  };
}

// Bundle each column as one string literal so the first search doesn't have to compile a large
// dynamic import. Split each column only on first use and decode just the chosen rows.
export function openPlaceIndex(data: typeof index) {
  let ids: string[] | undefined;
  let names: string[] | undefined;
  let prefectures: string[] | undefined;
  let details: string[] | undefined;
  const byPrefecture: Partial<Record<PlaceKind, ReadonlyMap<string, readonly number[]>>> = {};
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
  function row(i: number) {
    ids ??= data.ids.split('\n');
    prefectures ??= data.prefectures.split('\n');
    details ??= data.details.split('\n');
    const detail: Detail = JSON.parse(details[i]);
    return { id: ids[i], prefectureIds: prefectures[i].split('|'), detail };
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
        if (!includeCandidate) return matchPlaceNames(names, query, offset, accepts, preferResort);
        const isResort = ofKind('ski_resort');
        return matchPlaceNames(names, query, offset, accepts, preferResort, (i) =>
          includeCandidate(ids![i], isResort(i) ? 'ski_resort' : 'mountain'),
        );
      }
      return { selected: indexForId(placeId), candidates: [], total: 0 };
    },
    /** Rows of one kind by prefecture ID. A place on a border is listed under every prefecture it spans. */
    rowsByPrefecture(kind: PlaceKind) {
      const known = byPrefecture[kind];
      if (known) return known;
      const accepts = ofKind(kind);
      prefectures ??= data.prefectures.split('\n');
      const rows = new Map<string, number[]>();
      for (let i = 0; i < prefectures.length; i++) {
        if (!accepts(i)) continue;
        for (const id of prefectures[i].split('|')) {
          const listed = rows.get(id);
          if (listed) listed.push(i);
          else rows.set(id, [i]);
        }
      }
      return (byPrefecture[kind] = rows);
    },
    placeAt(i: number, lang: Language, point?: 'upper' | 'base') {
      const { id, prefectureIds, detail } = row(i);
      return describe(id, prefectureIds, detail, lang, point);
    },
    /** The location without its prefecture. A place that spans several keeps them all. */
    localityAt(i: number, lang: Language) {
      const { prefectureIds, detail } = row(i);
      return locationText(prefectureIds.length > 1 ? prefectureIds : [], detail, lang);
    },
  };
}

export const { indexForId, localityAt, lookup, placeAt, rowsByPrefecture } = openPlaceIndex(index);
