import { type Catalog, type Lift, type Point, pointId } from './catalog.ts';
import { distance, type Position } from './match.ts';
import { canRegisterLift, inside, type Observation, oneGroup } from './survey.ts';

type Diagnostic = { resort_id: string; area_id: string; severity: 'REVIEW' | 'WARNING' | 'ERROR'; reason: string };
const position = (row: { longitude: number; latitude: number }): Position => [row.longitude, row.latitude];

function terminal(l: Lift, end: Point['end']) {
  const { start_m, end_m } = l.properties;
  const start = end === 'upper' ? start_m > end_m : start_m < end_m;
  const [longitude, latitude] = l.geometry.coordinates.at(start ? 0 : -1)!;
  return { longitude, latitude, elevation_m: start ? start_m : end_m, lift_id: l.id };
}

export function compare(previous: Point[], candidate: Point[]) {
  const byId = new Map(previous.map((p) => [p.point_id, p]));
  const next = new Map(candidate.map((p) => [p.point_id, p]));
  return [...new Set([...byId.keys(), ...next.keys()])].sort().map((point_id) => {
    const old = byId.get(point_id),
      now = next.get(point_id);
    const shift = old && now ? distance(position(old), position(now)) : null;
    const change = old && now ? now.elevation_m - old.elevation_m : null;
    return {
      point_id,
      change: !old
        ? 'added'
        : !now
          ? 'unresolved'
          : JSON.stringify(old) === JSON.stringify(now)
            ? 'unchanged'
            : 'updated',
      old_lon: old?.longitude,
      old_lat: old?.latitude,
      old_m: old?.elevation_m,
      new_lon: now?.longitude,
      new_lat: now?.latitude,
      new_m: now?.elevation_m,
      distance_m: shift === null ? null : +shift.toFixed(2),
      delta_m: change,
      old_lift: old?.lift_id,
      new_lift: now?.lift_id,
    };
  });
}

// A resort and its optional areas are released as a unit. A failed update
// leaves the last reviewed rows in place, including their original dates.
export function generate(data: Catalog, raw: Observation[] = [], sample: (p: Position) => number | null = () => null) {
  const diagnostics: Diagnostic[] = [],
    candidates: Point[] = [],
    proposed: Point[] = [];
  const registry = new Map(data.lifts.map((l) => [l.id, l]));
  const sources = new Map(data.sources.map((s) => [s.source_id, s]));
  for (const r of data.resorts) {
    const id = r.resort_id;
    const old = data.published.filter((p) => p.resort_id === id);
    const points: Point[] = [];
    const nearby = raw.filter((o) => o.resorts.includes(id));
    const assigned = data.links.filter((l) => l.resort_id === id);
    // Unmapped survey windows need no lift review. Retain diagnostics for
    // registered equipment and previously published points that disappeared.
    if (!nearby.length && !old.length && !assigned.length && r.selection === 'pending') continue;
    let hold = false;
    const report = (severity: Diagnostic['severity'], reason: string, area_id = '') => {
      diagnostics.push({ resort_id: id, area_id, severity, reason });
      if (severity !== 'WARNING') hold = true;
    };
    if (r.status !== 'active' || r.selection === 'pending')
      report('REVIEW', 'Verify the facility, operating status and lift roles');
    if (r.status === 'retired' || r.status === 'suspended') {
      if (old.length) report('REVIEW', 'Check removal of existing public points');
      proposed.push(...old);
      continue;
    }
    if (assigned.some((l) => l.role === 'unknown')) report('REVIEW', 'Unknown lift role');
    if (nearby.some((o) => !canRegisterLift(o)))
      report('REVIEW', 'Incomplete, suspended, unmeasured or equal-height routes in search window');
    const windowsOverlap = nearby.some((o) => o.resorts.length > 1);
    if (windowsOverlap) report(r.selection === 'automatic' ? 'REVIEW' : 'WARNING', 'Overlapping search windows');
    if (
      data.lifts.some(
        (l) => l.properties.status === 'review_required' && l.geometry.coordinates.some((p) => inside(p, r)),
      )
    )
      report('REVIEW', 'Review new lifts in search window');
    const areas = data.areas.filter((a) => a.resort_id === id);
    for (const area of [undefined, ...areas]) {
      const areaId = area?.area_id ?? '';
      const rules = data.overrides.filter((o) => o.resort_id === id && o.area_id === areaId);
      const links = assigned.filter((l) => l.role === 'ski' && (!area || l.area_id === areaId));
      if (area && !rules.length && !links.length) continue;
      const lifts = [...new Set(links.map((l) => registry.get(l.lift_id)!))].filter(
        (l) => l.properties.status !== 'retired',
      );
      const usable = lifts.filter((l) => l.properties.status === 'active');
      if (usable.length !== lifts.length) report('REVIEW', 'Missing or unresolved ski lift', areaId);
      if (r.selection === 'automatic' && !area && (r.upper_m === null || r.base_m === null || !oneGroup(usable)))
        report('REVIEW', 'Automatic selection needs both reference heights and one group');
      const pair: Point[] = [];
      for (const end of ['upper', 'base'] as const) {
        const point_id = pointId(areaId || id, end);
        const previous = old.find((p) => p.point_id === point_id);
        const rule = rules.find((o) => o.end === end);
        let selected: ReturnType<typeof terminal> | undefined;
        if (rule?.mode === 'fixed') {
          const elevation_m = rule.elevation_m ?? sample(position(rule));
          if (elevation_m !== null)
            selected = { longitude: rule.longitude, latitude: rule.latitude, elevation_m, lift_id: '' };
        } else if (rule) {
          const lift = usable.find((l) => l.id === rule.lift_id);
          if (lift) {
            selected = terminal(lift, end);
            if (distance(position(selected), position(rule)) > 30)
              report('REVIEW', `${end} moved away from override anchor`, areaId);
            if (rule.elevation_m !== null) selected.elevation_m = rule.elevation_m;
          }
        } else {
          const ordered = usable
            .map((l) => terminal(l, end))
            .sort(
              (a, b) =>
                (end === 'upper' ? b.elevation_m - a.elevation_m : a.elevation_m - b.elevation_m) ||
                a.lift_id.localeCompare(b.lift_id),
            );
          const tied = ordered.filter((p) => p.elevation_m === ordered[0]?.elevation_m);
          selected = tied.find((p) => p.lift_id === previous?.lift_id) ?? ordered[0];
          if (tied.length > 1 && !tied.some((p) => p.lift_id === previous?.lift_id))
            report('REVIEW', `Tied ${end} endpoints`, areaId);
        }
        if (!selected) {
          report('REVIEW', `No confirmed ${end} endpoint`, areaId);
          continue;
        }
        const source_id =
          rule?.source_id ?? links.find((l) => l.lift_id === selected.lift_id)?.source_id ?? r.source_id;
        const p: Point = {
          point_id,
          resort_id: id,
          area_id: areaId,
          name_ja: area?.name_ja ?? r.name_ja,
          end,
          ...selected,
          source_id,
          verified_at: sources.get(source_id)!.verified_at,
        };
        const ref = end === 'upper' ? r.upper_m : r.base_m;
        if (!inside(position(p), r)) report('REVIEW', `${end} falls outside the facility search window`, areaId);
        if (!area && ref !== null && Math.abs(p.elevation_m - ref) > 30)
          report('REVIEW', `${end} differs from reference by more than 30 m`);
        if (previous) {
          if (previous.lift_id !== p.lift_id) report('REVIEW', `${end} lift changed`, areaId);
          if (distance(position(previous), position(p)) > 30) report('REVIEW', `${end} moved over 30 m`, areaId);
          if (Math.abs(previous.elevation_m - p.elevation_m) > 10)
            report('REVIEW', `${end} elevation changed over 10 m`, areaId);
        }
        pair.push(p);
      }
      if (pair.length === 2) {
        if (distance(position(pair[0]), position(pair[1])) === 0) report('ERROR', 'Coincident endpoints', areaId);
        if (pair[0].elevation_m <= pair[1].elevation_m) report('ERROR', 'Upper point must be above base', areaId);
        points.push(...pair);
      }
    }
    if (old.some((o) => !points.some((p) => p.point_id === o.point_id)))
      report('REVIEW', 'Previously published point is unresolved');
    candidates.push(...points);
    proposed.push(...(hold ? old : points));
  }
  const sort = (rows: Point[]) => rows.sort((a, b) => a.point_id.localeCompare(b.point_id));
  return {
    diagnostics,
    candidates: sort(candidates),
    proposed: sort(proposed),
    diff: compare(data.published, candidates),
  };
}
