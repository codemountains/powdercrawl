import { distanceKm } from '../../packages/snow-data/src/query/discovery.ts';
import type { Position } from './extract.ts';

export type { Position };
export type Route = { id: string; coordinates: Position[]; incomplete?: boolean; suspended?: boolean };
type Match = {
  previousId: string | null;
  currentId: string | null;
  status: 'matched' | 'ambiguous' | 'changed' | 'missing' | 'new';
  candidates: string[];
};

const competitionMeters = 30;
const toleranceMeters = 5;
const lengthChange = 0.05;
const precisionMeters = 1e-6; // Allow for rounding of lon/lat at inclusive thresholds.

export function distance(a: Position, b: Position): number {
  return 1000 * distanceKm(a[1], a[0], b[1], b[0]);
}

// Project onto a short segment in the local tangent plane, then measure in metres.
function nearSegment(p: Position, a: Position, b: Position, radius: number) {
  const scale = Math.cos((p[1] * Math.PI) / 180);
  const dx = (b[0] - a[0]) * scale;
  const dy = b[1] - a[1];
  const dot = (p[0] - a[0]) * scale * dx + (p[1] - a[1]) * dy;
  const t = dot <= 0 ? 0 : Math.min(1, dot / (dx * dx + dy * dy));
  return distance(p, [a[0] + t * (b[0] - a[0]), a[1] + t * dy]) <= radius + precisionMeters;
}

// Both ends of a split section can lie along the old lift, away from its stations.
function endsNearLine(section: Position[], line: Position[]) {
  const near = (p: Position) => line.some((b, i) => nearSegment(p, line[i - 1] ?? b, b, competitionMeters));
  return section.length > 0 && near(section[0]) && near(section.at(-1)!);
}

// Directed Hausdorff test. A segment's buffer is convex. Only bisect when
// different target segments cover the two ends, to catch gaps between vertices.
function covered(a: Position, b: Position, line: Position[]): boolean {
  let start = false;
  let end = false;
  for (let i = 1; i < line.length; i++) {
    const from = nearSegment(a, line[i - 1], line[i], toleranceMeters);
    const to = nearSegment(b, line[i - 1], line[i], toleranceMeters);
    if (from && to) return true;
    start ||= from;
    end ||= to;
  }
  if (!start || !end) return false;
  if (distance(a, b) < precisionMeters) return true;
  const mid: Position = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return covered(a, mid, line) && covered(mid, b, line);
}

function follows(a: Position[], b: Position[]) {
  return a.every((point, i) => i === 0 || covered(a[i - 1], point, b));
}

function length(line: Position[]) {
  return line.reduce((sum, point, i) => (i ? sum + distance(line[i - 1], point) : sum), 0);
}

function unchanged(old: Route, next: Route) {
  if (old.incomplete || old.suspended || next.incomplete || next.suspended) return false;
  const a = old.coordinates;
  const b = next.coordinates;
  const limit = toleranceMeters + precisionMeters;
  const aligned = (start: Position, end: Position) =>
    distance(a[0], start) <= limit && distance(a.at(-1)!, end) <= limit;
  if (!aligned(b[0], b.at(-1)!) && !aligned(b.at(-1)!, b[0])) return false;
  const original = length(a);
  const updated = length(b);
  if (!original || !updated || Math.abs(updated - original) > original * lengthChange + precisionMeters) return false;
  return follows(a, b) && follows(b, a);
}

function bounds(route: Route) {
  const latitudes = route.coordinates.map(([, lat]) => lat);
  return { route, south: Math.min(...latitudes), north: Math.max(...latitudes) };
}

export function matchRoutes(previous: Route[], current: Route[]): Match[] {
  const targets = current.map((route) => ({ ...bounds(route), count: 0 }));
  // Reject distant pairs cheaply before comparing geometry across all of Japan.
  const padding = competitionMeters / 110_000;
  const groups = previous.map((route) => {
    const { south, north } = bounds(route);
    const nearby = targets.filter((target) => {
      if (south > target.north + padding || north < target.south - padding) return false;
      const other = target.route.coordinates;
      return endsNearLine(route.coordinates, other) || endsNearLine(other, route.coordinates);
    });
    for (const target of nearby) target.count++;
    return { route, nearby };
  });

  const rows = groups.map(({ route, nearby }): Match => {
    const previousId = route.id;
    const candidates = nearby.map(({ route }) => route.id).sort();
    if (!nearby.length) return { previousId, currentId: null, status: 'missing', candidates };
    const [target] = nearby;
    if (nearby.length > 1 || target.count > 1) return { previousId, currentId: null, status: 'ambiguous', candidates };
    if (!unchanged(route, target.route)) return { previousId, currentId: null, status: 'changed', candidates };
    return { previousId, currentId: target.route.id, status: 'matched', candidates: [] };
  });
  for (const { route, count } of targets) {
    if (!count) rows.push({ previousId: null, currentId: route.id, status: 'new', candidates: [] });
  }
  return rows;
}
