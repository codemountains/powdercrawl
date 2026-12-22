import { isDeepStrictEqual } from 'node:util';
import type { Catalog, Lift, Resort } from './catalog.ts';
import { extractLines, type Position } from './extract.ts';
import { checksum, elevation, type loadSnapshot } from './gsi.ts';
import { distance, matchRoutes, type Route } from './match.ts';

export type Observation = Route & { start_m: number | null; end_m: number | null; resorts: string[] };

export function hasTerrainProfile(o: Observation): o is Observation & { start_m: number; end_m: number } {
  return !o.incomplete && o.start_m !== null && o.end_m !== null && o.start_m !== o.end_m;
}

export function canRegisterLift(o: Observation): o is Observation & { start_m: number; end_m: number } {
  return !o.suspended && hasTerrainProfile(o);
}

export function inside([x, y]: Position, r: Resort) {
  return r.west <= x && x <= r.east && r.south <= y && y <= r.north;
}

// Presence on the detailed map is independent of service, elevation and
// ownership. Shared or incomplete lines still warrant a boundary check.
export function unmappedResorts(resorts: Resort[], observations: Observation[]) {
  const unmapped = new Set(resorts.map((r) => r.resort_id));
  for (const line of observations) {
    for (const id of line.resorts) unmapped.delete(id);
  }
  return unmapped;
}

export function survey(tiles: Awaited<ReturnType<typeof loadSnapshot>>, resorts: Resort[]) {
  const { overview, detail, images } = tiles;
  const discovery = extractLines(overview);
  const observations: Observation[] = extractLines(detail).map((line) => {
    const coordinates = line.coordinates.map(([x, y]): Position => [+x.toFixed(6), +y.toFixed(6)]);
    const a = coordinates[0],
      b = coordinates.at(-1)!;
    return {
      ...line,
      coordinates,
      id: 'obs-' + checksum(JSON.stringify(coordinates)).slice(0, 16),
      start_m: elevation(a, images),
      end_m: elevation(b, images),
      resorts: resorts.filter((r) => inside(a, r) || inside(b, r)).map((r) => r.resort_id),
    };
  });
  if (new Set(observations.map((o) => o.id)).size !== observations.length)
    throw Error('Duplicate observation geometry');
  return { discovery, observations };
}

function route(l: Lift): Route {
  return { id: l.id, coordinates: l.geometry.coordinates };
}
function shifted(old: Lift, now: Observation) {
  const { start_m, end_m } = old.properties;
  const first = old.geometry.coordinates[0];
  const reverse = distance(first, now.coordinates[0]) > distance(first, now.coordinates.at(-1)!);
  const start = reverse ? now.end_m : now.start_m;
  const end = reverse ? now.start_m : now.end_m;
  return (
    start === null ||
    end === null ||
    (start - end) * (start_m - end_m) <= 0 ||
    Math.abs(start_m - start) > 10 ||
    Math.abs(end_m - end) > 10
  );
}

export function oneGroup(lifts: Lift[]) {
  return oneNetwork(lifts.map((l) => l.geometry.coordinates));
}

export function oneNetwork(lines: Position[][]) {
  const todo = new Set(lines);
  const connected = new Set(lines.slice(0, 1));
  for (const line of connected) {
    todo.delete(line);
    for (const other of todo) {
      if (line.some((a) => other.some((b) => distance(a, b) <= 500))) connected.add(other);
    }
  }
  return !todo.size;
}

// Nearby parallel lifts still compete on a replay of the map that was reviewed.
// Reuse IDs only if the entire connected group is an exact one-to-one copy.
function replayReviewedGroups(
  matches: ReturnType<typeof matchRoutes>,
  records: Map<string, Lift>,
  current: Map<string, Observation>,
  version: string,
) {
  const pending = new Set(matches.filter((row) => row.status === 'ambiguous'));
  for (const first of pending) {
    const ids = new Set(first.candidates);
    const group = [];
    // Iteration also visits candidates added via another competing lift.
    for (const id of ids) {
      for (const row of pending) {
        if (!row.candidates.includes(id)) continue;
        pending.delete(row);
        group.push(row);
        for (const candidate of row.candidates) ids.add(candidate);
      }
    }
    if (group.length !== ids.size) continue;
    const pairs = new Map<string, typeof first>();
    for (const row of group) {
      const lift = records.get(row.previousId!)!;
      const props = lift.properties;
      if (props.status !== 'active' || props.version !== version) break;
      const exact = row.candidates
        .map((id) => current.get(id)!)
        .filter((o) => isDeepStrictEqual(o.coordinates, lift.geometry.coordinates));
      if (exact.length !== 1) break;
      const [o] = exact;
      if (!canRegisterLift(o) || o.start_m !== props.start_m || o.end_m !== props.end_m) break;
      pairs.set(o.id, row);
    }
    if (pairs.size !== group.length) continue;
    for (const [id, row] of pairs) {
      row.status = 'matched';
      row.currentId = id;
      row.candidates = [];
    }
  }
}

export function reconcile(catalog: Catalog, observations: Observation[], version: string) {
  const lifts = structuredClone(catalog.lifts);
  const records = new Map(lifts.map((l) => [l.id, l]));
  const current = new Map(observations.map((o) => [o.id, o]));
  const matches = matchRoutes(lifts.filter((l) => l.properties.status !== 'retired').map(route), observations);
  replayReviewedGroups(matches, records, current, version);
  let next = Math.max(0, ...lifts.map((l) => Number(l.id.slice(5))));
  const changes = matches.map(({ previousId, currentId, status, candidates }) => {
    const before = previousId ? records.get(previousId) : undefined;
    const observation = currentId ? current.get(currentId) : undefined;
    let id = previousId;
    let action: string = status;
    if (status === 'new' && observation) {
      if (!observation.resorts.length || !canRegisterLift(observation)) {
        action = 'unresolved';
      } else {
        const { start_m, end_m, coordinates } = observation;
        id = 'lift-' + String(++next).padStart(6, '0');
        lifts.push({
          type: 'Feature',
          id,
          geometry: { type: 'LineString', coordinates },
          properties: { version, start_m, end_m, name_ja: '', status: 'review_required', successors: [] },
        });
      }
    } else if (before) {
      const props = before.properties;
      if (!observation) {
        props.status = status === 'missing' ? 'missing' : 'review_required';
      } else if (shifted(before, observation)) {
        action = 'height-change';
        props.status = 'review_required';
      } else if (props.status !== 'active') {
        action = props.status === 'missing' ? 'returned' : 'pending';
        props.status = 'review_required';
      } else {
        before.geometry.coordinates = observation.coordinates;
        Object.assign(props, { start_m: observation.start_m, end_m: observation.end_m, version });
      }
    }
    return {
      lift_id: id,
      observation_id: currentId,
      action,
      candidates: candidates.join(' '),
      resorts: observation?.resorts.join(' ') ?? '',
    };
  });
  const links = [...catalog.links];
  // Only the first inventory can opt into automatic assignment. The operator
  // must have verified that every line in the window serves a ski run.
  for (const r of catalog.resorts) {
    if (
      r.selection !== 'automatic' ||
      r.status !== 'active' ||
      catalog.lifts.some((l) => l.geometry.coordinates.some((p) => inside(p, r))) ||
      catalog.links.some((l) => l.resort_id === r.resort_id) ||
      catalog.published.some((p) => p.resort_id === r.resort_id) ||
      catalog.overrides.some((o) => o.resort_id === r.resort_id) ||
      r.upper_m === null ||
      r.base_m === null
    )
      continue;
    const window = observations.filter((o) => o.resorts.includes(r.resort_id));
    const ids = new Set(changes.filter((c) => c.action === 'new' && c.resorts === r.resort_id).map((c) => c.lift_id));
    if (!window.length || ids.size !== window.length || window.some((o) => !o.coordinates.every((p) => inside(p, r))))
      continue;
    const group = lifts.filter((l) => ids.has(l.id));
    if (!oneGroup(group)) continue;
    const heights = group.flatMap((l) => [l.properties.start_m, l.properties.end_m]);
    if (Math.abs(Math.max(...heights) - r.upper_m) > 30 || Math.abs(Math.min(...heights) - r.base_m) > 30) continue;
    for (const lift of group) {
      lift.properties.status = 'active';
      links.push({ resort_id: r.resort_id, area_id: '', lift_id: lift.id, role: 'ski', source_id: r.source_id });
    }
  }
  return { lifts, changes, links };
}
